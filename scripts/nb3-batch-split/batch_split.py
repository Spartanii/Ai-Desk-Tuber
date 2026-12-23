"""Batch-split anime character art into Live2D starter parts with Nano Banana 3.

Usage:
    uv run scripts/nb3-batch-split/batch_split.py <image or folder> <out_dir> [--workers 8] [--only name1,name2] [--exclude word1,word2]
    uv run scripts/nb3-batch-split/batch_split.py <image> --out <out_dir> --part <id> --prompt "<instruction>" [--box x,y,w,h] [--ref ref.png] [--layer gen.png]

Template (see .agents/skills/nb3-live2d-studio/references/nb3-batch-split-template.md). Per image, 4 calls:
    P1 body   (whole image)          -> back hair / body / arms+props / head / headwear
    P2 face   (head crop, after P1)  -> face base / brows / eyes / nose+mouth
    P3 hair   (head crop, after P1)  -> bangs / side hair x2 / shadowed rear insert (alongside P2)
    P4 eyes   (eye crop, after P2)   -> sclera / iris / highlight / upper lashes / lower lashes
Every returned layer is snapped back onto its input with SIFT (Nano Banana 3 often zooms the head layer).
Each pass is cached in <out>/<name>/raw/<pass>/<request hash>/.
Final parts are full-canvas RGBA PNGs in <out>/<name>/parts/, stacked in filename order, named with
this Studio's part IDs (_R = character's right = viewer's left).

Environment: GEMINI_API_KEY (required on cache miss), NB3_MODEL (default gemini-nano-banana-3).
Prompts live in prompts/<pass>.txt next to this script; edit them there.
"""
import argparse, base64, hashlib, io, json, math, os, pathlib, re, shlex, sys, threading, time, traceback, unicodedata, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

try:
    import numpy as np
    from PIL import Image, ImageDraw
except ModuleNotFoundError as _img_err:  # allow --help / collect() before running uv sync
    np = None
    Image = None
    ImageDraw = None
    _MISSING_IMG_DEP = _img_err
else:
    _MISSING_IMG_DEP = None

MODEL = os.environ.get("NB3_MODEL", "gemini-nano-banana-3")
URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
MAX_H = 2752                      # final canvas height cap (P1 comes back at ~2752 px tall anyway)
ASPECTS = {"1:1": 1.0, "2:3": 2 / 3, "3:4": 3 / 4, "9:16": 9 / 16}
LOCK = threading.Lock()

PROMPT_DIR = pathlib.Path(__file__).resolve().parent / "prompts"
PROMPTS = {p.stem: p.read_text(encoding="utf-8") for p in sorted(PROMPT_DIR.glob("p*.txt"))}

# final part list: (file name, pass, layer index, split into character-R/L halves)
PARTS = [
    ("00_background", "p1_body", 0, False),
    ("01_back_hair", "p1_body", 1, False),          # back hair + tail / wings / cape behind the body
    ("02_body_inner", "p1_body", 2, False),         # neck, torso clothing, skirt, legs, shoes
    ("03_arms", "p1_body", 3, False),               # both arms + held props; split arm_R / arm_L by hand
    ("04_face_base", "p2_face", 1, False),
    ("05_nose_mouth", "p2_face", 4, False),
    ("06_eye_sclera", "p4_eyes", 1, True),
    ("07_eye_iris", "p4_eyes", 2, True),
    ("08_eye_highlight_main", "p4_eyes", 3, True),
    ("09_eye_lashes_lower", "p4_eyes", 5, True),
    ("10_eye_lashes_upper", "p4_eyes", 4, True),    # includes the eyelid crease
    ("11_brow", "p2_face", 2, True),
    ("12_hair_side_R", "p3_hair", 2, False),        # viewer's left = character's right
    ("13_hair_side_L", "p3_hair", 3, False),
    ("14_hair_bangs", "p3_hair", 1, False),         # includes the ahoge
    ("15_headwear", "p1_body", 5, False),
]
REFS = [("ref_head_whole", "p1_body", 4), ("ref_eyes_whole", "p2_face", 3)]
REAR_HAIR_PROMPT = (
    "Imagine the face lifted off. Paint a solid continuous opaque interior behind the entire face "
    "and a movement margin around both cheeks. Carry the neighboring nape hair's shadow value, hue "
    "and strand direction through the hidden region. On white or silver hair use its local lavender "
    "or gray shadow. Keep exposed highlights on the outside. No face-shaped opening, bright crown "
    "inside the hair, face outline, skin, duplicated fringe or black disk. Preserve all visible "
    "hair and its original length."
)


def log(name, msg):
    with LOCK:
        print(time.strftime("%H:%M:%S"), f"[{name}]", msg, flush=True)


class Blocked(Exception):
    pass


def images_in(node, found):
    if isinstance(node, dict):
        if node.get("type") == "image" and isinstance(node.get("data"), str):
            found.append(node)
            return
        for v in node.values():
            images_in(v, found)
    elif isinstance(node, list):
        for v in node:
            images_in(v, found)


def strip(node):
    if isinstance(node, dict):
        return {k: ("<%d chars>" % len(v) if k in ("data", "signature") and isinstance(v, str) else strip(v)) for k, v in node.items()}
    if isinstance(node, list):
        return [strip(v) for v in node]
    return node


_SHA256_DIR_RE = re.compile(r"^[0-9a-f]{64}$")


def _pass_label(raw_dir):
    """Return the human-readable pass tag for `<out>/<name>/raw/<tag>/<sha256>` or direct `<dir>/<tag>` paths."""
    raw_path = pathlib.Path(raw_dir)
    if _SHA256_DIR_RE.fullmatch(raw_path.name) and raw_path.parent.name:
        return raw_path.parent.name
    return raw_path.name


def request_dir(raw_dir, png, prompt, aspect, n_layers, extra_bytes=()):
    # Keep old versions when the input, model, prompt, or extra references change: stale splits must never pass as new results.
    settings = json.dumps([MODEL, URL, "2K", aspect, n_layers, prompt]).encode()
    h = hashlib.sha256(settings + png)
    if extra_bytes:
        h.update(f"\0refs:{len(extra_bytes)}\0".encode())
        for blob in extra_bytes:
            h.update(f"{len(blob)}\0".encode())
            h.update(blob)
    return raw_dir / h.hexdigest()


def split_pass(img, tag, aspect, raw, n_layers, name, sem, key):
    # The request hash isolates versions; the underlying cache still handles integrity checks and atomic writes.
    encoded = io.BytesIO()
    img.save(encoded, "PNG")
    prompt = PROMPTS[tag]
    folder = request_dir(raw / tag, encoded.getvalue(), prompt, aspect, n_layers)
    layers = call_api(img, prompt, aspect, folder, n_layers, name, sem, key)
    for index, layer in enumerate(layers[1:], 1):
        if layer.getchannel("A").getextrema()[0] == 255:
            raise ValueError(f"{tag} layer {index} needs native transparency. Inspect {folder}")
    return layers


def read_layer(source, index):
    with Image.open(source) as im:
        if im.format != "PNG" or (index and im.mode != "RGBA"):
            raise ValueError(f"Layer {index} must be a native PNG with alpha for foreground parts")
        if index and im.getchannel("A").getextrema()[0] == 255:
            raise ValueError(f"Layer {index} has no transparent background")
        return im.convert("RGBA")


def _require_imaging_deps():
    if _MISSING_IMG_DEP is not None:
        raise ModuleNotFoundError(
            f"{_MISSING_IMG_DEP}. Run 'uv sync' (or invoke via 'uv run scripts/nb3-batch-split/batch_split.py ...') first."
        ) from _MISSING_IMG_DEP


def _atomic_write_bytes(path, payload):
    tmp = path.parent / f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
    try:
        tmp.write_bytes(payload)
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def call_api(img, prompt, aspect, raw_dir, n_layers, name, sem, key, ref_images=()):
    """Return list of PIL layers; cached in raw_dir."""
    _require_imaging_deps()
    pass_label = _pass_label(raw_dir)
    raw_dir.mkdir(parents=True, exist_ok=True)
    cache_paths = [raw_dir / f"layer_{i}.png" for i in range(n_layers)]
    if all(p.is_file() for p in cache_paths):
        try:
            return [read_layer(p, i) for i, p in enumerate(cache_paths)]
        except Exception as e:
            if not key:
                raise RuntimeError(
                    f"{pass_label}: cached layer invalid ({e}); set GEMINI_API_KEY to regenerate"
                ) from e
            log(name, f"{pass_label} cached layer invalid ({e!r}), refetching")
            for p in cache_paths:
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass
    if not key:
        raise RuntimeError(f"{pass_label}: cache miss, set GEMINI_API_KEY for generation")
    buf = io.BytesIO()
    img.save(buf, "PNG")
    input_png = buf.getvalue()
    _atomic_write_bytes(raw_dir / "input.png", input_png)
    _atomic_write_bytes(raw_dir / "prompt.txt", prompt.encode("utf-8"))
    input_items = [{"type": "image", "mime_type": "image/png", "data": base64.b64encode(input_png).decode()}]
    for idx, ref_im in enumerate(ref_images):
        rbuf = io.BytesIO()
        ref_im.save(rbuf, "PNG")
        rpng = rbuf.getvalue()
        _atomic_write_bytes(raw_dir / f"ref_{idx}.png", rpng)
        input_items.append({"type": "image", "mime_type": "image/png", "data": base64.b64encode(rpng).decode()})
    input_items.append({"type": "text", "text": prompt})
    body = {
        "model": MODEL,
        "input": input_items,
        "generation_config": {"thinking_level": "high"},
        "response_format": {"type": "image", "aspect_ratio": aspect, "mime_type": "image/png", "image_size": "2K"},
    }
    data_bytes = json.dumps(body).encode()
    last = None
    max_attempts = 5
    for attempt in range(max_attempts):
        retry_wait = None
        data = None
        with sem:
            t0 = time.time()
            try:
                req = urllib.request.Request(URL, data=data_bytes, headers={
                    "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": "2026-05-20"})
                with urllib.request.urlopen(req, timeout=1200) as resp:
                    data = json.load(resp)
            except urllib.error.HTTPError as e:
                try:
                    txt = e.read()[:1500].decode("utf-8", "replace")
                finally:
                    e.close()
                last = f"HTTP {e.code}: {txt[:300]}"
                if e.code == 400 and ("prohibited" in txt.lower() or "safety" in txt.lower() or "blocked" in txt.lower()):
                    raise Blocked(last)
                if e.code == 400 and "token count" not in txt:
                    raise RuntimeError(last)
                log(name, f"{pass_label} attempt {attempt + 1} failed: {last}")
                retry_wait = 30 * (attempt + 1)
            except Exception as e:  # timeouts, connection resets
                last = repr(e)
                log(name, f"{pass_label} attempt {attempt + 1} failed: {last}")
                retry_wait = 20 * (attempt + 1)
        if retry_wait is not None:
            if attempt + 1 < max_attempts:
                time.sleep(retry_wait)
            continue
        if not isinstance(data, dict):
            last = f"unexpected JSON payload ({type(data).__name__})"
            log(name, f"{pass_label} attempt {attempt + 1} failed: {last}")
            if attempt + 1 < max_attempts:
                time.sleep(20 * (attempt + 1))
            continue
        took = time.time() - t0
        _atomic_write_bytes(
            raw_dir / "response.json",
            json.dumps(strip(data), ensure_ascii=False, indent=1).encode("utf-8"),
        )
        found = []
        images_in(data.get("steps", data), found)
        if len(found) != n_layers:
            last = f"expected {n_layers} layers, got {len(found)} (status {data.get('status')})"
            if attempt + 1 < max_attempts:
                log(name, f"{pass_label} attempt {attempt + 1}: {last}, retrying")
                time.sleep(20 * (attempt + 1))
            else:
                log(name, f"{pass_label} attempt {attempt + 1} failed: {last}")
            continue
        try:
            decoded = []
            for index, blk in enumerate(found):
                raw_bytes = base64.b64decode(blk["data"])
                im = read_layer(io.BytesIO(raw_bytes), index)
                out_buf = io.BytesIO()
                im.save(out_buf, "PNG")
                decoded.append((im, out_buf.getvalue()))
        except Exception as e:
            last = f"invalid layer payload: {e!r}"
            log(name, f"{pass_label} attempt {attempt + 1} failed: {last}")
            if attempt + 1 < max_attempts:
                time.sleep(20 * (attempt + 1))
            continue
        for p in cache_paths:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        layers = []
        for i, (im, png_bytes) in enumerate(decoded):
            _atomic_write_bytes(raw_dir / f"layer_{i}.png", png_bytes)
            layers.append(im)
        log(name, f"{pass_label} ok: {len(found)} layers in {took:.0f}s, usage {(data.get('usage') or {}).get('total_tokens')}")
        return layers
    raise RuntimeError(f"{pass_label} gave up: {last}")


_TLS = threading.local()


def _features(gray, mask=None):
    import cv2
    if not hasattr(_TLS, "sift"):
        _TLS.sift = cv2.SIFT_create(nfeatures=6000)
    return _TLS.sift.detectAndCompute(gray, mask)


def estimate_shift(layer, ref_feats, ref_size):
    """Similarity transform (layer -> ref) from SIFT matches. Returns (2x3 matrix, inliers) or (None, n)."""
    import cv2
    rgba = layer.convert("RGBA")
    arr = np.asarray(rgba.resize(ref_size, Image.LANCZOS) if rgba.size != ref_size else rgba)
    a = arr[..., 3]
    if (a > 128).sum() < 400:
        return None, 0
    gray = cv2.cvtColor(np.ascontiguousarray(arr[..., :3]), cv2.COLOR_RGB2GRAY)
    mask = cv2.erode((a > 128).astype(np.uint8) * 255, np.ones((5, 5), np.uint8))
    kp, des = _features(gray, mask)
    rkp, rdes = ref_feats
    if des is None or len(kp) < 8 or rdes is None:
        return None, 0
    pairs = cv2.BFMatcher().knnMatch(des, rdes, k=2)
    good = [m for m, n in (p for p in pairs if len(p) == 2) if m.distance < 0.75 * n.distance]
    if len(good) < 10:
        return None, len(good)
    src = np.float32([kp[m.queryIdx].pt for m in good])
    dst = np.float32([rkp[m.trainIdx].pt for m in good])
    M, inl = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=3.0, maxIters=5000)
    n = int(inl.sum()) if inl is not None else 0
    if M is None or n < 10:
        return None, n
    return M, n


def warp_rgba(img, M, size):
    """Resize `img` into `size` coordinates and warp in premultiplied float32 RGBA to prevent dark edge halos."""
    import cv2
    rgba = img.convert("RGBA")
    if rgba.size != size:
        rgba = rgba.resize(size, Image.LANCZOS)
    arr = np.asarray(rgba, dtype=np.float32)
    alpha = arr[..., 3:4] / 255.0
    premul = np.empty_like(arr)
    premul[..., :3] = arr[..., :3] * alpha
    premul[..., 3:4] = arr[..., 3:4]
    warped = cv2.warpAffine(
        premul,
        M,
        size,
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0.0, 0.0, 0.0, 0.0),
    )
    out_a = np.clip(warped[..., 3:4], 0.0, 255.0)
    out_a_u8 = np.rint(out_a).astype(np.uint8)
    valid = out_a_u8 > 0
    scale = np.where(valid, 255.0 / np.maximum(out_a, 0.5), 0.0)
    out_rgb_u8 = np.rint(np.clip(warped[..., :3] * scale, 0.0, 255.0)).astype(np.uint8)
    out = np.concatenate([out_rgb_u8, out_a_u8], axis=-1)
    return Image.fromarray(out, "RGBA")


def register_layers(layers, ref_img, name, tag, use_layer0):
    """Snap every returned layer back onto the input image (Banana sometimes returns a part zoomed or shifted).
    use_layer0: layer 0 is a full picture (crop passes) -> its transform is the fallback for weak layers."""
    import cv2
    if not layers:
        return [], []
    size = layers[0].size
    ref = np.asarray(ref_img.convert("RGB").resize(size, Image.LANCZOS))
    feats = _features(cv2.cvtColor(np.ascontiguousarray(ref), cv2.COLOR_RGB2GRAY))
    base = None
    if use_layer0:
        l0 = layers[0].convert("RGBA")
        l0.putalpha(255)
        base, _ = estimate_shift(l0, feats, size)
    out, report = [layers[0] if base is None else None], []
    todo = list(range(1, len(layers))) if not use_layer0 else list(range(len(layers)))
    for i in todo:
        l = layers[i]
        if i == 0:
            M, n, used = base, 0, "layer0"
        else:
            M, n = estimate_shift(l, feats, size)
            used = "match"
            if M is None and base is not None:
                M, used = base, "layer0"
        if M is None:
            fixed, info = l, {"layer": i, "fix": "none", "inliers": n}
        else:
            s = float(np.hypot(M[0, 0], M[1, 0]))
            if abs(s - 1) < 0.006 and abs(M[0, 2]) < 2 and abs(M[1, 2]) < 2:
                fixed, info = l, {"layer": i, "fix": "aligned", "inliers": n}
            elif not (0.25 < s < 4):
                fixed, info = l, {"layer": i, "fix": "rejected", "scale": round(s, 3), "inliers": n}
            else:
                fixed = warp_rgba(l, M, size)
                info = {"layer": i, "fix": used, "scale": round(s, 3), "dx": round(float(M[0, 2]), 1), "dy": round(float(M[1, 2]), 1), "inliers": n}
                if abs(s - 1) > 0.02 or abs(M[0, 2]) > 8 or abs(M[1, 2]) > 8:
                    log(name, f"{tag} layer {i} re-registered: scale {s:.3f}, shift {M[0, 2]:.0f},{M[1, 2]:.0f} ({used}, {n} inliers)")
        if i == 0:
            out[0] = fixed
        else:
            out.append(fixed)
        report.append(info)
    return out, report


def bg_color(img):
    a = np.asarray(img.convert("RGB"))
    c = np.concatenate([a[:8, :8].reshape(-1, 3), a[:8, -8:].reshape(-1, 3), a[-8:, :8].reshape(-1, 3), a[-8:, -8:].reshape(-1, 3)])
    return tuple(int(v) for v in np.median(c, axis=0))


def pick_aspect(w, h):
    if not (math.isfinite(w) and math.isfinite(h) and w > 0 and h > 0):
        raise ValueError(f"Invalid dimensions for pick_aspect: w={w!r}, h={h!r}")
    r = w / h
    return min(ASPECTS, key=lambda k: abs(ASPECTS[k] - r))


def robust_bbox(layer, lo=0.5, hi=99.5):
    a = np.asarray(layer)[..., 3]
    ys, xs = np.nonzero(a > 128)
    if len(xs) < 50:
        return None
    return (float(np.percentile(xs, lo)), float(np.percentile(ys, lo)), float(np.percentile(xs, hi)), float(np.percentile(ys, hi)))


def crop_square(src, cx, cy, side, out_px, fill):
    side = max(1, int(round(side)))
    x0, y0 = int(round(cx - side / 2)), int(round(cy - side / 2))
    canvas = Image.new("RGB", (side, side), fill)
    canvas.paste(src, (-x0, -y0))
    return canvas.resize((out_px, out_px), Image.LANCZOS), (x0, y0, side)


def place(layer, box, size):
    """Resize a crop-pass layer back to box=(x0,y0,side) or (x0,y0,w,h) and paste on a transparent canvas of `size`."""
    if len(box) == 3:
        x0, y0, bw = box
        bh = bw
    else:
        x0, y0, bw, bh = box
    bw, bh = max(1, int(round(bw))), max(1, int(round(bh)))
    full = Image.new("RGBA", size, (0, 0, 0, 0))
    full.paste(layer.resize((bw, bh), Image.LANCZOS), (int(round(x0)), int(round(y0))))
    return full


def extract_native_part(
    layer,
    box,
    src_size,
    canvas_size,
    alpha_thresh=16,
    pad_px=2,
    max_dim=2048,
    src_x_clip=None,
):
    """Crop a tight RGBA sprite directly from an un-downscaled pass layer and return
    `(native_im, logical_bounds)` in `canvas_size=(CW, CH)` rig.json coordinates.

    `box` is `(x0, y0, box_w, box_h)` (or 3-tuple `(x0, y0, side)`) in `src_size=(W, H)` pixels.
    Preserves the full native resolution of local passes (e.g. 1536x1536 face/eye crops)
    without ever resizing down through full-canvas `place()` or `MAX_H`.
    """
    if len(box) == 3:
        bx0, by0, bw = box
        bh = bw
    else:
        bx0, by0, bw, bh = box
    lw, lh = layer.size
    if (
        lw <= 0
        or lh <= 0
        or not (math.isfinite(bx0) and math.isfinite(by0) and math.isfinite(bw) and math.isfinite(bh))
        or bw <= 0
        or bh <= 0
    ):
        return None, None
    arr = np.asarray(layer.convert("RGBA")).copy()
    if src_x_clip is not None:
        clip_x0, clip_x1 = src_x_clip
        if clip_x0 is not None:
            lx0 = int(round((clip_x0 - bx0) * lw / bw))
            arr[:, : max(0, min(lw, lx0)), 3] = 0
        if clip_x1 is not None:
            lx1 = int(round((clip_x1 - bx0) * lw / bw))
            arr[:, max(0, min(lw, lx1)) :, 3] = 0
    # Clip to source image frame [0..W, 0..H] so padded margins never leak into bounds
    W, H = src_size
    CW, CH = canvas_size
    if not (
        math.isfinite(W)
        and math.isfinite(H)
        and W > 0
        and H > 0
        and math.isfinite(CW)
        and math.isfinite(CH)
        and CW > 0
        and CH > 0
    ):
        return None, None
    vx0 = max(0, int(np.floor((0 - bx0) * lw / bw)))
    vy0 = max(0, int(np.floor((0 - by0) * lh / bh)))
    vx1 = min(lw, int(np.ceil((W - bx0) * lw / bw)))
    vy1 = min(lh, int(np.ceil((H - by0) * lh / bh)))
    if vx1 <= vx0 or vy1 <= vy0:
        return None, None
    sub_a = arr[vy0:vy1, vx0:vx1, 3]
    ys, xs = np.nonzero(sub_a >= alpha_thresh)
    if len(xs) == 0:
        return None, None
    x0 = max(vx0, vx0 + int(xs.min()) - pad_px)
    y0 = max(vy0, vy0 + int(ys.min()) - pad_px)
    x1 = min(vx1, vx0 + int(xs.max()) + 1 + pad_px)
    y1 = min(vy1, vy0 + int(ys.max()) + 1 + pad_px)
    crop = arr[y0:y1, x0:x1].copy()
    if crop.shape[0] > 4 and crop.shape[1] > 4:
        crop[0, :, 3] = 0
        crop[-1, :, 3] = 0
        crop[:, 0, 3] = 0
        crop[:, -1, 3] = 0
    im = Image.fromarray(crop, "RGBA")
    if max(im.width, im.height) > max_dim:
        s = max_dim / max(im.width, im.height)
        im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
    # Map native pixel rectangle [x0..x1, y0..y1] -> src pixels -> logical CWxCH bounds
    sx0 = bx0 + x0 * (bw / lw)
    sy0 = by0 + y0 * (bh / lh)
    sx1 = bx0 + x1 * (bw / lw)
    sy1 = by0 + y1 * (bh / lh)
    kx, ky = CW / W, CH / H
    bounds = {
        "x": round(sx0 * kx, 2),
        "y": round(sy0 * ky, 2),
        "w": round((sx1 - sx0) * kx, 2),
        "h": round((sy1 - sy0) * ky, 2),
    }
    return im, bounds


def split_lr(layer, cx, half_window):
    """Split a two-eye layer at the emptiest column within cx ± half_window, where cx is the centre of the
    eye pair (P2 eyes layer). Returns (character-R = viewer-left, character-L).

    The search window comes from the eye pair, not from the layer itself, so a layer drawn on one side
    only (one faint lower lash) lands whole on that side and the other half comes out empty. Columns are
    scored by pixels at alpha >= 16, the same threshold as the empty-file check; among equally empty
    columns the one closest to cx wins."""
    a = np.asarray(layer)[..., 3]
    lo, hi = max(0, int(cx - half_window)), min(a.shape[1], int(cx + half_window) + 1)
    if hi > lo:
        cols = (a[:, lo:hi] >= 16).sum(axis=0)
        best = lo + np.flatnonzero(cols == cols.min())
        cut = int(best[np.argmin(np.abs(best - cx))])
    else:
        cut = int(cx)
    arr = np.asarray(layer).copy()
    left, right = arr.copy(), arr.copy()
    left[:, cut:, 3] = 0
    right[:, :cut, 3] = 0
    return Image.fromarray(left), Image.fromarray(right)


def magenta_sheet(items, path, thumb=360):
    if not items:
        sheet = Image.new("RGB", (thumb, thumb + 18), "white")
        ImageDraw.Draw(sheet).text((8, thumb // 2), "(no non-empty parts)", fill="black")
        sheet.save(path, quality=88)
        return
    cols = 6
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * thumb, rows * (thumb + 18)), "white")
    d = ImageDraw.Draw(sheet)
    for i, (label, im) in enumerate(items):
        t = im.copy()
        t.thumbnail((thumb, thumb))
        bg = Image.new("RGBA", t.size, (255, 0, 255, 255))
        bg.alpha_composite(t)
        x, y = (i % cols) * thumb, (i // cols) * (thumb + 18)
        sheet.paste(bg.convert("RGB"), (x + (thumb - t.width) // 2, y))
        d.text((x + 4, y + thumb + 2), label, fill="black")
    sheet.save(path, quality=88)


def _load_src(src_path):
    with Image.open(src_path) as raw_src:
        if raw_src.mode not in ("RGBA", "LA", "P"):
            return raw_src.convert("RGB")
        flat = Image.new("RGBA", raw_src.size, (255, 255, 255, 255))
        flat.alpha_composite(raw_src.convert("RGBA"))
        return flat.convert("RGB")


def _inspect_rear_hair(back, face, out, insert=None):
    from check_rear_hair import inspect_rear_hair
    return inspect_rear_hair(back, face, out, insert)


def _write_review_sheets(src, finals, out, CW, CH, status):
    stack = Image.new("RGBA", (CW, CH), (0, 0, 0, 0))
    for fn, im in finals:
        stack.alpha_composite(im)
    stack.convert("RGB").save(out / "restack.jpg", quality=90)
    orig = np.asarray(src.resize((CW, CH), Image.LANCZOS), dtype=np.float32)
    diff = np.abs(np.asarray(stack.convert("RGB"), dtype=np.float32) - orig)
    fg = np.zeros((CH, CW), bool)
    for fn, im in finals:
        if fn != "00_background":
            fg |= np.asarray(im)[..., 3] > 128
    status["restack_diff_all"] = round(float(diff.mean()), 2)
    status["restack_diff_character"] = round(float(diff[fg].mean()), 2) if fg.any() else None
    side_by_side = Image.new("RGB", (CW * 2, CH), "white")
    side_by_side.paste(src.resize((CW, CH)), (0, 0))
    side_by_side.paste(stack.convert("RGB"), (CW, 0))
    side_by_side.thumbnail((1600, 1600))
    side_by_side.save(out / "compare.jpg", quality=85)
    magenta_sheet([(fn, im) for fn, im in finals if fn != "00_background"], out / "contact.jpg")


def process(src_path, name, out_root, sem, key, rear_required=True):
    _require_imaging_deps()
    out = out_root / name
    raw = out / "raw"
    src = _load_src(src_path)
    W, H = src.size
    fill = bg_color(src)
    status = {"name": name, "source": str(src_path), "size": [W, H], "passes": {}}

    # ---- P1: whole body, padded to the nearest supported aspect ratio
    aspect = pick_aspect(W, H)
    r = ASPECTS[aspect]
    PW, PH = (W, round(W / r)) if W / H > r else (round(H * r), H)
    ox, oy = (PW - W) // 2, (PH - H) // 2
    padded = Image.new("RGB", (PW, PH), fill)
    padded.paste(src, (ox, oy))
    scale_in = min(1.0, 2752 / max(PW, PH))
    p1_in = padded.resize((max(1, round(PW * scale_in)), max(1, round(PH * scale_in))), Image.LANCZOS) if scale_in < 1 else padded
    t0 = time.time()
    p1 = split_pass(p1_in, "p1_body", aspect, raw, 6, name, sem, key)
    p1, rep = register_layers(p1, p1_in, name, "p1_body", use_layer0=False)
    status["passes"]["p1_body"] = {"aspect": aspect, "registration": rep}
    p1_full = [l.resize((PW, PH), Image.LANCZOS).crop((ox, oy, ox + W, oy + H)) for l in p1]

    # ---- head crop from the P1 head layer (+ headwear is excluded on purpose)
    hb = robust_bbox(p1_full[4])
    if hb is None:
        raise RuntimeError("P1 head layer is empty")
    hx0, hy0, hx1, hy1 = hb
    if hy0 > 0.5 * H or (hx1 - hx0) > 0.8 * W:
        raise RuntimeError(f"P1 head layer looks misplaced after registration: bbox {hb}")
    hw = hx1 - hx0
    hh = min(hy1 - hy0, 1.25 * hw)            # long side locks: keep the face end only
    side = max(1.0, max(hw, hh) * 1.15)
    head_in, head_box = crop_square(src, (hx0 + hx1) / 2, hy0 + hh / 2, side, 1536, fill)
    status["head_box"] = head_box

    with ThreadPoolExecutor(2) as ex:
        f2 = ex.submit(split_pass, head_in, "p2_face", "1:1", raw, 5, name, sem, key)
        f3 = ex.submit(split_pass, head_in, "p3_hair", "1:1", raw, 5, name, sem, key)
        p2 = f2.result()
        p2, rep = register_layers(p2, head_in, name, "p2_face", use_layer0=True)
        status["passes"]["p2_face"] = {"registration": rep}
        p2_full = [place(l, head_box, (W, H)) for l in p2]
        p3, rep = register_layers(f3.result(), head_in, name, "p3_hair", use_layer0=True)
        status["passes"]["p3_hair"] = {"registration": rep}
        p3_full = [place(l, head_box, (W, H)) for l in p3]
        if rear_required:
            p1_full[1], check = _inspect_rear_hair(p1_full[1], p2_full[1], out, p3_full[4])
            status["rear_hair"] = check
            log(name, f"Rear hair: {check['missing_pixels']} missing pixels. Inspect shadow in rear_hair.png "
                      f"(behind jaw {check['behind_jaw_luma']}, nearby {check['nearby_luma']}).")
        else:
            status["rear_hair"] = {"status": "not_applicable"}
        # ---- eye crop from the P2 eyes layer
        eb = robust_bbox(p2_full[3])
        if eb is None:
            raise RuntimeError("P2 eyes layer is empty")
        ex0, ey0, ex1, ey1 = eb
        eside = max(1.0, max(ex1 - ex0, ey1 - ey0) * 1.4)
        eyes_in, eye_box = crop_square(src, (ex0 + ex1) / 2, (ey0 + ey1) / 2, eside, 1536, fill)
        status["eye_box"] = eye_box
        status["eye_width_px_in_input"] = round((ex1 - ex0) / eside * 1536)
        p4 = split_pass(eyes_in, "p4_eyes", "1:1", raw, 6, name, sem, key)
        p4, rep = register_layers(p4, eyes_in, name, "p4_eyes", use_layer0=True)
        status["passes"]["p4_eyes"] = {"registration": rep}
    # long side locks / braids run past the head crop: continue them with the P1 head layer outside the box
    bx0, by0, bs = head_box
    tail = np.asarray(p1_full[4]).copy()
    keep = np.ones(tail.shape[:2], bool)
    inner = (max(bx0, 0), max(by0, 0), min(bx0 + bs, W), min(by0 + int(bs * 0.97), H))   # 3% overlap at the bottom edge
    keep[inner[1]:inner[3], inner[0]:inner[2]] = False
    tail[~keep, 3] = 0
    if (tail[..., 3] > 128).sum() > 200:
        cx = bx0 + bs // 2
        for idx, (lo, hi) in ((2, (0, cx)), (3, (cx, W))):
            part = tail.copy()
            part[:, :lo, 3] = 0
            part[:, hi:, 3] = 0
            ext = Image.fromarray(part)
            ext.alpha_composite(p3_full[idx])
            p3_full[idx] = ext
        status["side_hair_extended"] = True
    p4_full = [place(l, eye_box, (W, H)) for l in p4]
    by_pass = {"p1_body": p1_full, "p2_face": p2_full, "p3_hair": p3_full, "p4_eyes": p4_full}
    # Native un-downscaled sources + their (x0, y0, bw, bh) boxes in src (W, H) space
    p1_native = [(p1_full[1] if i == 1 else p1[i], (0, 0, W, H) if i == 1 else (-ox, -oy, PW, PH)) for i in range(len(p1))]
    side_ext = bool(status.get("side_hair_extended"))
    p3_native = [
        (p3_full[i], (0, 0, W, H)) if (side_ext and i in (2, 3)) else (p3[i], head_box)
        for i in range(len(p3))
    ]
    native_by_pass = {
        "p1_body": p1_native,
        "p2_face": [(l, head_box) for l in p2],
        "p3_hair": p3_native,
        "p4_eyes": [(l, eye_box) for l in p4],
    }

    # ---- assemble final parts at canvas <= MAX_H tall + native-resolution tight components in parts_native/
    k = min(1.0, MAX_H / H)
    CW, CH = max(1, round(W * k)), max(1, round(H * k))
    parts_dir, native_dir, ref_dir = out / "parts", out / "parts_native", out / "reference"
    parts_dir.mkdir(parents=True, exist_ok=True)
    native_dir.mkdir(parents=True, exist_ok=True)
    ref_dir.mkdir(parents=True, exist_ok=True)
    finals, manifest = [], []
    for fname, ps, idx, lr in PARTS:
        lay = by_pass[ps][idx]
        nat_lay, nat_box = native_by_pass[ps][idx]
        if fname == "00_background":
            lay = lay.copy()
            lay.putalpha(255)
        if lr:
            a_lr = np.asarray(lay)[..., 3]
            cx_lr, hw_lr = (ex0 + ex1) / 2, 0.2 * (ex1 - ex0)
            lo_lr, hi_lr = max(0, int(cx_lr - hw_lr)), min(a_lr.shape[1], int(cx_lr + hw_lr) + 1)
            if hi_lr > lo_lr:
                cols_lr = (a_lr[:, lo_lr:hi_lr] >= 16).sum(axis=0)
                best_lr = lo_lr + np.flatnonzero(cols_lr == cols_lr.min())
                cut_src = int(best_lr[np.argmin(np.abs(best_lr - cx_lr))])
            else:
                cut_src = int(cx_lr)
            half_r, half_l = split_lr(lay, cx_lr, hw_lr)   # viewer-left half is the character's right
            side = lambda s: fname.replace("eye_", f"eye_{s}_", 1) if "eye_" in fname else f"{fname}_{s}"
            outs = [(side("R"), half_r, (None, cut_src)), (side("L"), half_l, (cut_src, None))]   # e.g. 06_eye_R_sclera, 11_brow_R
        else:
            outs = [(fname, lay, None)]
        for fn, im, x_clip in outs:
            im = im.resize((CW, CH), Image.LANCZOS) if k < 1 else im
            if fn != "00_background" and np.asarray(im)[..., 3].max() < 16:
                manifest.append({"file": None, "part": fn, "note": "empty"})
                continue
            im.save(parts_dir / f"{fn}.png", optimize=True)
            finals.append((fn, im))
            entry = {"file": f"parts/{fn}.png", "part": fn, "pass": ps, "layer": idx, "bbox": robust_bbox(im) if fn != "00_background" else None}
            if fn != "00_background":
                nat_im, nat_bounds = extract_native_part(nat_lay, nat_box, (W, H), (CW, CH), src_x_clip=x_clip)
                if nat_im is not None and nat_bounds is not None:
                    nat_im.save(native_dir / f"{fn}.png", optimize=True)
                    entry["native_file"] = f"parts_native/{fn}.png"
                    entry["native_size"] = [nat_im.width, nat_im.height]
                    entry["native_scale"] = round(nat_im.width / max(1.0, nat_bounds["w"]), 2)
                    entry["bounds"] = nat_bounds
            manifest.append(entry)
    for fname, ps, idx in REFS:
        im = by_pass[ps][idx]
        im = im.resize((CW, CH), Image.LANCZOS) if k < 1 else im
        im.save(ref_dir / f"{fname}.png", optimize=True)

    # ---- restack check + contact sheet
    _write_review_sheets(src, finals, out, CW, CH, status)
    status["parts"] = manifest
    status["seconds"] = round(time.time() - t0)
    _atomic_write_bytes(
        out / "manifest.json",
        json.dumps(status, ensure_ascii=False, indent=1).encode("utf-8"),
    )
    if status["rear_hair"].get("status") == "repair":
        cmd = (
            f"uv run scripts/nb3-batch-split/batch_split.py {shlex.quote(str(src_path))} "
            f"--out {shlex.quote(str(out))} --part back_hair --prompt {shlex.quote(REAR_HAIR_PROMPT)}"
        )
        log(name, f"Rear hair needs repair. Run:\n  {cmd}")
        raise ValueError(f"Rear hair needs repair. See {out / 'rear_hair.png'}\nRun: {cmd}")
    log(name, f"REVIEW {len(finals)} parts, diff char {status['restack_diff_character']}, {status['seconds']}s")
    return status


def _find_manifest_entry(parts, part_id):
    norm = re.sub(r"^\d+_", "", part_id)
    for idx, entry in enumerate(parts):
        p = entry.get("part", "")
        if p == part_id or re.sub(r"^\d+_", "", p) == norm:
            return idx, entry
    return None, None


def _square_box_for_part(logical_box, src_size, canvas_size, margin=1.4):
    W, H = src_size
    CW, CH = canvas_size
    if not (
        math.isfinite(W)
        and math.isfinite(H)
        and W > 0
        and H > 0
        and math.isfinite(CW)
        and math.isfinite(CH)
        and CW > 0
        and CH > 0
    ):
        raise ValueError(
            f"Invalid dimensions for _square_box_for_part: src_size={src_size!r}, canvas_size={canvas_size!r}"
        )
    bx, by, bw, bh = logical_box
    sx, sy, sw, sh = bx * (W / CW), by * (H / CH), bw * (W / CW), bh * (H / CH)
    side = min(max(1.0, max(sw, sh) * margin, min(W, H) * 0.15), max(max(sw, sh) * 1.05, max(W, H) * 1.1))
    return sx + sw / 2, sy + sh / 2, side


def repaint_part(src_path, name, out_root, part_id, sem, key, prompt=None, box=None, layer_path=None, ref_paths=None):
    """Repaint an existing part or generate a missing part via NB3 (--prompt) or an external RGBA PNG (--layer)."""
    _require_imaging_deps()
    out = out_root if ((out_root / "manifest.json").is_file() or (out_root / "parts").is_dir()) else (out_root / name)
    src = _load_src(src_path)
    W, H = src.size
    fill = bg_color(src)
    k = min(1.0, MAX_H / H)
    CW, CH = max(1, round(W * k)), max(1, round(H * k))

    manifest_path = out / "manifest.json"
    status = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {
        "name": name, "source": str(src_path), "size": [W, H], "passes": {}, "parts": []
    }
    manifest = status.setdefault("parts", [])
    norm_id = re.sub(r"^\d+_", "", part_id)
    match_idx, existing = _find_manifest_entry(manifest, part_id)
    fn = existing["part"] if existing is not None else next(
        (f for f, _, _, lr in PARTS if not lr and (f == part_id or re.sub(r"^\d+_", "", f) == norm_id)), part_id
    )
    b = existing.get("bounds") if existing else None
    bb = existing.get("bbox") if existing else None
    logical_box = (
        box if box is not None
        else (float(b["x"]), float(b["y"]), float(b["w"]), float(b["h"])) if isinstance(b, dict) and all(m in b for m in ("x", "y", "w", "h"))
        else (float(bb[0]), float(bb[1]), float(bb[2]) - float(bb[0]), float(bb[3]) - float(bb[1])) if isinstance(bb, (list, tuple)) and len(bb) == 4
        else (0.0, 0.0, float(CW), float(CH)) if norm_id == "back_hair" and layer_path is None
        else None
    )

    pass_tag = f"part_{norm_id}"
    if layer_path is not None:
        ext_layer = read_layer(layer_path, 1)
        layer_ar = ext_layer.width / ext_layer.height
        if box is not None:
            target_w, target_h = box[2] * (W / CW), box[3] * (H / CH)
            box_ar = target_w / target_h
            if abs(layer_ar - box_ar) / max(layer_ar, box_ar) > 0.15:
                raise ValueError(
                    f"Part {part_id!r} layer aspect ({ext_layer.width}x{ext_layer.height}) does not match "
                    f"--box aspect ({box[2]:g}x{box[3]:g}); pass a --box matching the layer's aspect ratio"
                )
            nat_box = (box[0] * (W / CW), box[1] * (H / CH), target_w, target_h)
        elif abs(layer_ar - (W / H)) <= 0.08:
            nat_box = (0.0, 0.0, float(W), float(H))
        else:
            raise ValueError(
                f"Part {part_id!r} layer aspect ({ext_layer.width}x{ext_layer.height}) does not match "
                f"source canvas ({W}x{H}); pass explicit --box x,y,w,h matching the layer's placement rectangle"
            )
        bx0, by0, bw, bh = nat_box
        ref_crop = Image.new("RGB", (max(1, int(round(bw))), max(1, int(round(bh)))), fill)
        ref_crop.paste(src, (-int(round(bx0)), -int(round(by0))))
        if ref_crop.size != ext_layer.size:
            ref_crop = ref_crop.resize(ext_layer.size, Image.LANCZOS)
        reg_layers, reg_report = register_layers([ref_crop.convert("RGBA"), ext_layer], ref_crop, name, pass_tag, use_layer0=False)
        target_layer = reg_layers[1]
    else:
        if logical_box is None:
            raise ValueError(f"Part {part_id!r} has no bounds in manifest; pass --box x,y,w,h")
        if not prompt or not prompt.strip():
            raise ValueError(f"--prompt is required when generating part {part_id!r}")
        cx, cy, side = _square_box_for_part(logical_box, (W, H), (CW, CH))
        crop_im, nat_box = crop_square(src, cx, cy, side, 1536, fill)
        ref_ims, ref_blobs = [], []
        for rp in (ref_paths or ()):
            with Image.open(rp) as raw_ref:
                ref_im = raw_ref.convert("RGBA" if "A" in raw_ref.getbands() else "RGB")
            rbuf = io.BytesIO()
            ref_im.save(rbuf, "PNG")
            ref_ims.append(ref_im)
            ref_blobs.append(rbuf.getvalue())
        full_prompt = PROMPTS["part"].replace("{part_id}", norm_id).replace("{instruction}", prompt.strip())
        if ref_ims:
            full_prompt += (
                "\nAdditional attached reference image(s) show the target shape/appearance to match "
                "while keeping exact canvas alignment with image 1."
            )
        encoded = io.BytesIO()
        crop_im.save(encoded, "PNG")
        folder = request_dir(out / "raw" / pass_tag, encoded.getvalue(), full_prompt, "1:1", 2, extra_bytes=ref_blobs)
        layers = call_api(crop_im, full_prompt, "1:1", folder, 2, name, sem, key, ref_images=ref_ims)
        layers, reg_report = register_layers(layers, crop_im, name, pass_tag, use_layer0=True)
        target_layer = layers[1]

    full_src = place(target_layer, nat_box, (W, H))
    full_canvas = full_src.resize((CW, CH), Image.LANCZOS) if k < 1 else full_src
    if np.asarray(full_canvas)[..., 3].max() < 16:
        raise ValueError(f"Part {part_id!r} layer is empty after placement")
    nat_im, nat_bounds = extract_native_part(target_layer, nat_box, (W, H), (CW, CH))
    if nat_im is None or nat_bounds is None:
        raise ValueError(f"Part {part_id!r} has no visible pixels inside source bounds")

    parts_dir, native_dir = out / "parts", out / "parts_native"
    parts_dir.mkdir(parents=True, exist_ok=True)
    native_dir.mkdir(parents=True, exist_ok=True)
    full_canvas.save(parts_dir / f"{fn}.png", optimize=True)
    nat_im.save(native_dir / f"{fn}.png", optimize=True)

    entry = {
        "file": f"parts/{fn}.png", "part": fn, "pass": pass_tag, "layer": 1,
        "bbox": robust_bbox(full_canvas), "native_file": f"parts_native/{fn}.png",
        "native_size": [nat_im.width, nat_im.height],
        "native_scale": round(nat_im.width / max(1.0, nat_bounds["w"]), 2), "bounds": nat_bounds,
    }
    if layer_path is not None:
        entry["layer_source"] = pathlib.Path(layer_path).name
    if match_idx is not None:
        manifest[match_idx] = entry
    else:
        manifest.append(entry)
    status.setdefault("passes", {})[pass_tag] = {"box": [round(float(v), 2) for v in nat_box], "registration": reg_report}

    if norm_id == "back_hair":
        _, face_entry = _find_manifest_entry(manifest, "face_base")
        face_path = (out / face_entry["file"]) if (face_entry and face_entry.get("file")) else (parts_dir / "04_face_base.png")
        if face_path.is_file():
            with Image.open(face_path) as face_raw:
                face_im = face_raw.convert("RGBA")
            if face_im.size != full_canvas.size:
                face_im = face_im.resize(full_canvas.size, Image.LANCZOS)
            _, check = _inspect_rear_hair(full_canvas, face_im, out)
            status["rear_hair"] = check
            log(name, f"Rear hair: {check['missing_pixels']} missing pixels ({check['status']}). "
                      f"Inspect shadow in rear_hair.png (behind jaw {check['behind_jaw_luma']}, nearby {check['nearby_luma']}).")

    finals = []
    for item in manifest:
        rel = item.get("file")
        if rel and (out / rel).is_file():
            with Image.open(out / rel) as part_im:
                finals.append((item["part"], part_im.convert("RGBA")))
    _write_review_sheets(src, finals, out, CW, CH, status)
    _atomic_write_bytes(manifest_path, json.dumps(status, ensure_ascii=False, indent=1).encode("utf-8"))
    if norm_id == "back_hair" and status.get("rear_hair", {}).get("status") == "repair":
        check = status["rear_hair"]
        cmd = (
            f"uv run scripts/nb3-batch-split/batch_split.py {shlex.quote(str(src_path))} "
            f"--out {shlex.quote(str(out))} --part back_hair --prompt {shlex.quote(REAR_HAIR_PROMPT)}"
        )
        raise ValueError(
            f"Rear hair still needs repair ({check['missing_pixels']} missing pixels). "
            f"See {out / 'rear_hair.png'}\nRun: {cmd}"
        )
    log(name, f"PART {fn} updated ({nat_im.width}x{nat_im.height} native, bounds {nat_bounds})")
    return status


_WIN_RESERVED = {
    "con", "prn", "aux", "nul",
    *(f"com{i}" for i in range(1, 10)),
    *(f"lpt{i}" for i in range(1, 10)),
}


def sanitize_name(parts):
    """Build a cross-platform directory slug preserving Unicode letters (e.g. CJK) and ASCII identifiers."""
    raw = unicodedata.normalize("NFC", "-".join(parts)).lower()
    cleaned = unicodedata.normalize("NFC", re.sub(r"[^\w.-]+", "-", raw).strip(".-"))
    if not cleaned:
        return "image"
    if cleaned.split(".")[0] in _WIN_RESERVED:
        return f"_{cleaned}"
    return cleaned


def _is_within(path, parent):
    try:
        path.relative_to(parent)
        return True
    except ValueError:
        return False


def collect(src, exclude=(), out_root=None):
    src = pathlib.Path(src)
    clean_exclude = [
        unicodedata.normalize("NFC", w).strip().lower()
        for w in exclude
        if w and w.strip()
    ]
    if src.is_file():
        files = [src]
    else:
        src_resolved = src.resolve()
        skip_dir = None
        if out_root is not None:
            out_resolved = pathlib.Path(out_root).resolve()
            if out_resolved != src_resolved and _is_within(out_resolved, src_resolved):
                skip_dir = out_resolved
        files = []
        for dirpath, dirnames, filenames in os.walk(src):
            cur = pathlib.Path(dirpath)
            if skip_dir is not None:
                dirnames[:] = [
                    d for d in sorted(dirnames)
                    if not _is_within((cur / d).resolve(), skip_dir)
                ]
            else:
                dirnames.sort()
            for fname in sorted(filenames):
                fp = cur / fname
                if skip_dir is not None and _is_within(fp.resolve(), skip_dir):
                    continue
                files.append(fp)
        files.sort()
    items = []
    used = set()
    for p in files:
        if p.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
            continue
        rel = p.relative_to(src).with_suffix("") if src.is_dir() else pathlib.Path(p.stem)
        base = sanitize_name(rel.parts)
        raw_rel_lower = unicodedata.normalize("NFC", "/".join(rel.parts)).lower()
        if any(w in base or w in raw_rel_lower for w in clean_exclude):
            continue
        name = base
        suffix_idx = 2
        while name in used:
            name = f"{base}-{suffix_idx}"
            suffix_idx += 1
        used.add(name)
        items.append((p, name))
    return items


def _positive_int(value):
    try:
        n = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError(f"invalid int value: {value!r}")
    if n < 1:
        raise argparse.ArgumentTypeError("must be >= 1")
    return n


def _split_csv(raw):
    if raw is None:
        return None
    return [part.strip() for part in raw.split(",") if part.strip()]


def _parse_box(raw):
    parts = [p.strip() for p in raw.split(",")]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError(f"--box must be x,y,w,h (got {raw!r})")
    try:
        x, y, w, h = (float(p) for p in parts)
    except ValueError:
        raise argparse.ArgumentTypeError(f"--box values must be numbers (got {raw!r})")
    if not all(math.isfinite(v) for v in (x, y, w, h)):
        raise argparse.ArgumentTypeError("--box values must be finite numbers")
    if w <= 0 or h <= 0:
        raise argparse.ArgumentTypeError("--box width and height must be > 0")
    return (x, y, w, h)


def parse_args(argv=None):
    parser = argparse.ArgumentParser(
        description="Batch-split anime character art into Live2D starter parts with Nano Banana 3.",
    )
    parser.add_argument("chars", type=pathlib.Path, help="Input image file or folder of images")
    parser.add_argument("out_root", nargs="?", type=pathlib.Path, help="Output directory")
    parser.add_argument("--out", dest="out_flag", type=pathlib.Path, help="Output directory (alias for positional out_root)")
    parser.add_argument(
        "--workers",
        type=_positive_int,
        default=8,
        help="Maximum concurrent API calls (default: 8, must be >= 1)",
    )
    parser.add_argument(
        "--only",
        default=None,
        help="Comma-separated output names to run (case-insensitive)",
    )
    parser.add_argument(
        "--exclude",
        default=None,
        help="Comma-separated substrings to skip (case-insensitive)",
    )
    parser.add_argument("--no-rear-hair", default="", help="Comma-separated names with intentionally visible background behind the face")
    parser.add_argument("--part", default=None, help="Single part ID to repaint or generate (e.g. back_hair, mouth_cavity)")
    parser.add_argument("--prompt", default=None, help="Painting instruction for --part")
    parser.add_argument(
        "--box",
        type=_parse_box,
        default=None,
        help="Target canvas rect x,y,w,h (from manifest 'bounds', not 'bbox'). With --prompt, expands to a 1.4x square crop; with --layer, defines the exact placement rect",
    )
    parser.add_argument(
        "--ref",
        action="append",
        type=pathlib.Path,
        default=None,
        help="Extra reference image for --part (repeatable; e.g. step-1 open-mouth reference)",
    )
    parser.add_argument("--layer", type=pathlib.Path, default=None, help="Externally generated RGBA PNG for --part")
    ns = parser.parse_args(argv)
    if ns.out_flag is not None:
        if ns.out_root is not None:
            parser.error("specify either positional out_root or --out, not both")
        ns.out_root = ns.out_flag
    if ns.out_root is None:
        parser.error("the following argument is required: out_root (or --out)")
    if ns.part is not None:
        ns.part = ns.part.strip()
        if not ns.part or any(sep in ns.part for sep in ("/", "\\", "..")):
            parser.error(f"invalid --part id: {ns.part!r}")
        if (not ns.prompt or not ns.prompt.strip()) and ns.layer is None:
            parser.error("--part requires --prompt (or --layer)")
        if ns.layer is not None and ns.ref:
            parser.error("--ref cannot be combined with --layer")
    elif ns.prompt is not None or ns.box is not None or ns.layer is not None or ns.ref:
        parser.error("--prompt, --box, --ref, and --layer require --part")
    only_tokens = _split_csv(ns.only)
    ns.only = (
        {unicodedata.normalize("NFC", t).lower() for t in only_tokens}
        if ns.only is not None
        else None
    )
    ns.exclude = [
        unicodedata.normalize("NFC", t).lower()
        for t in (_split_csv(ns.exclude) or [])
    ]
    return ns


def main(argv=None):
    args = parse_args(argv)
    if _MISSING_IMG_DEP is not None:
        sys.exit(f"Missing dependency: {_MISSING_IMG_DEP}. Run 'uv sync' (or invoke via 'uv run scripts/nb3-batch-split/batch_split.py ...') first.")
    chars, out_root = args.chars, args.out_root
    if not chars.exists():
        sys.exit(f"Input path not found: {chars}")
    if out_root.exists() and not out_root.is_dir():
        sys.exit(f"Output path exists and is not a directory: {out_root}")
    if chars.is_dir() and out_root.resolve() == chars.resolve():
        sys.exit("Output directory cannot be the same as the input folder.")
    workers, only, exclude = args.workers, args.only, args.exclude
    items = [(p, n) for p, n in collect(chars, exclude, out_root=out_root) if only is None or n in only]
    exceptions = {unicodedata.normalize("NFC", t).lower() for t in _split_csv(args.no_rear_hair)}
    if not items:
        print("0 images matched; nothing to do.", flush=True)
        return
    out_root.mkdir(parents=True, exist_ok=True)
    key = os.environ.get("GEMINI_API_KEY")
    sem = threading.Semaphore(workers)
    if args.part:
        if len(items) != 1:
            sys.exit("--part requires a single character image (pass a file or narrow with --only)")
        if args.layer is not None and not args.layer.is_file():
            sys.exit(f"Layer file not found: {args.layer}")
        for rp in (args.ref or ()):
            if not rp.is_file():
                sys.exit(f"Reference image not found: {rp}")
        p, n = items[0]
        try:
            repaint_part(
                p, n, out_root, args.part, sem, key,
                prompt=args.prompt, box=args.box, layer_path=args.layer, ref_paths=args.ref,
            )
        except Exception as e:
            log(n, f"FAILED: {e}")
            traceback.print_exc()
            sys.exit(1)
        return
    print(f"{len(items)} images, {workers} concurrent API calls", flush=True)
    results = {}

    def run(item):
        p, n = item
        try:
            options = {}
            if n in exceptions:
                options["rear_required"] = False
            res = process(p, n, out_root, sem, key, **options)
        except Blocked as e:
            log(n, f"BLOCKED by content filter: {e}")
            res = {"name": n, "error": "blocked", "detail": str(e)}
        except Exception as e:
            log(n, f"FAILED: {e}")
            traceback.print_exc()
            res = {"name": n, "error": "failed", "detail": str(e)}
        with LOCK:
            results[n] = res

    with ThreadPoolExecutor(max(1, min(len(items), workers))) as ex:
        list(ex.map(run, items))
    summary = [{"name": n, **({k: v for k, v in r.items() if k in ("error", "detail", "rear_hair", "restack_diff_character", "seconds")})} for n, r in sorted(results.items())]
    _atomic_write_bytes(
        out_root / "summary.json",
        json.dumps(summary, ensure_ascii=False, indent=1).encode("utf-8"),
    )
    ok = sum(1 for s in summary if "error" not in s)
    print(f"finished: {ok}/{len(summary)} ready for visual review", flush=True)
    if not summary or ok != len(summary):
        sys.exit(1)


if __name__ == "__main__":
    main()
