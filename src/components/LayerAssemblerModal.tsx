import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PartSide } from 'banana-live2d-player';
import {
  AlertTriangle,
  Download,
  Eye,
  Layers,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { CharacterPack } from '../characters/types';
import { writeZip } from '../export/zipWriter';
import { useI18n } from '../i18n/translations';
import { PromptDialog } from './PromptDialog';
import {
  ASSEMBLER_IGNORE_ROLE,
  ASSEMBLER_ROLE_GROUPS,
  assembleRigFromLayers,
  commitPreviewPacksIfMounted,
  guessPartRoleFromFilename,
  LayerAssemblyError,
  sanitizePackId,
  validateAssemblyLayers,
  zipEntriesToLocalFiles,
  type AssemblerRoleChoice,
  type DecodedRgbaLayer,
  type LayerAssemblyWarning,
} from '../packages/layerAssembler';
import {
  buildAvatarPng,
  decodeLayerImageFile,
  downloadZipBlob,
  encodeRgbaCropToPng,
} from '../packages/layerAssemblerBrowser';
import { browserCreateObjectUrl, parseLocalCharacterFiles } from '../packages/localCharacterPack';
import { EXTENSION_HUB_COPY, type LayerAssemblerCopy } from '../packages/packageI18n';

interface AssemblerLayerRow extends DecodedRgbaLayer {
  readonly uid: string;
  readonly previewUrl: string;
}

export interface LayerAssemblerModalProps {
  onClose: () => void;
  onCommit: (packs: readonly CharacterPack[]) => void;
  reservedIds?: ReadonlySet<string>;
}

function formatError(err: unknown, copy: LayerAssemblerCopy): string {
  if (err instanceof LayerAssemblyError) {
    const details = err.details ?? {};
    const fileName = typeof details.fileName === 'string' ? details.fileName : '';
    switch (err.code) {
      case 'NO_FILES':
        return copy.errors.NO_FILES;
      case 'TOO_MANY_PARTS':
        return copy.errors.TOO_MANY_PARTS(Number(details.count ?? 0), Number(details.limit ?? 128));
      case 'CANVAS_TOO_LARGE':
        return copy.errors.CANVAS_TOO_LARGE(
          fileName,
          Number(details.width ?? 0),
          Number(details.height ?? 0),
          Number(details.limit ?? 4096)
        );
      case 'CANVAS_MISMATCH': {
        const layers = Array.isArray(details.layers)
          ? (details.layers as Array<{ fileName: string; width: number; height: number }>)
          : [];
        const summary = layers.map((l) => `${l.fileName} (${l.width}×${l.height})`).join(', ');
        return copy.errors.CANVAS_MISMATCH(summary);
      }
      case 'EMPTY_LAYER':
        return copy.errors.EMPTY_LAYER(fileName);
      case 'MISSING_BASE_LAYER':
        return copy.errors.MISSING_BASE_LAYER;
      case 'INVALID_RGBA':
        return copy.errors.INVALID_RGBA(fileName);
      case 'UNSUPPORTED_FILE':
        return copy.errors.UNSUPPORTED_FILE(fileName);
      case 'DECODE_FAILED':
        return copy.errors.DECODE_FAILED(fileName);
    }
  }
  return err instanceof Error ? err.message : String(err);
}

function formatWarning(w: LayerAssemblyWarning, copy: LayerAssemblerCopy): string {
  switch (w.code) {
    case 'DUPLICATE_ROLE':
      return copy.warnings.DUPLICATE_ROLE(w.fileName ?? '', w.partId ?? '');
    case 'MULTIPLE_FACE_BASE':
      return copy.warnings.MULTIPLE_FACE_BASE(w.fileName ?? '', w.partId ?? '');
    case 'MISSING_FACE_BASE':
      return copy.warnings.MISSING_FACE_BASE;
  }
}

export default function LayerAssemblerModal({
  onClose,
  onCommit,
  reservedIds,
}: LayerAssemblerModalProps) {
  const { locale } = useI18n();
  const copy = EXTENSION_HUB_COPY[locale].assembler;
  const titleId = useId();
  const descId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextUidRef = useRef(1);
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  const [characterName, setCharacterName] = useState('Custom Character');
  const [rows, setRows] = useState<AssemblerLayerRow[]>([]);
  const [dragging, setDragging] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [working, setWorking] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const revokeUrl = useCallback((url: string) => {
    if (previewUrlsRef.current.delete(url)) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore teardown revoke errors
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const tracked = previewUrlsRef.current;
    return () => {
      mountedRef.current = false;
      for (const url of tracked) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore teardown revoke errors
        }
      }
      tracked.clear();
    };
  }, []);

  const packId = useMemo(() => sanitizePackId(characterName), [characterName]);

  const activeRows = useMemo(
    () => rows.filter((r) => r.assignment.role !== ASSEMBLER_IGNORE_ROLE),
    [rows]
  );

  const expectedDims = useMemo(() => {
    if (activeRows.length === 0) return null;
    return { width: activeRows[0].width, height: activeRows[0].height };
  }, [activeRows]);

  const validation = useMemo(() => {
    if (rows.length === 0) {
      return { error: null as string | null, warnings: [] as readonly LayerAssemblyWarning[] };
    }
    try {
      const result = validateAssemblyLayers(rows);
      return { error: null, warnings: result.warnings };
    } catch (err) {
      return { error: formatError(err, copy), warnings: [] as readonly LayerAssemblyWarning[] };
    }
  }, [rows, copy]);

  const addFiles = useCallback(
    async (fileList: FileList | readonly File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0 || busyRef.current) return;
      busyRef.current = true;
      setActionError(null);
      setStatusNote(null);
      setDecoding(true);
      const added: AssemblerLayerRow[] = [];
      const errors: string[] = [];

      try {
        for (const file of files) {
          try {
            const decoded = await decodeLayerImageFile(file);
            if (!mountedRef.current) {
              for (const row of added) revokeUrl(row.previewUrl);
              return;
            }
            const previewUrl = URL.createObjectURL(file);
            previewUrlsRef.current.add(previewUrl);
            added.push({
              uid: `layer-${nextUidRef.current++}`,
              previewUrl,
              fileName: decoded.fileName,
              width: decoded.width,
              height: decoded.height,
              rgba: decoded.rgba,
              assignment: guessPartRoleFromFilename(decoded.fileName),
            });
          } catch (err) {
            if (!mountedRef.current) {
              for (const row of added) revokeUrl(row.previewUrl);
              return;
            }
            errors.push(formatError(err, copy));
          }
        }

        if (!mountedRef.current) {
          for (const row of added) revokeUrl(row.previewUrl);
          return;
        }
        if (added.length > 0) {
          setRows((prev) => [...prev, ...added]);
        }
        if (errors.length > 0) {
          setActionError(errors.join(' '));
        }
      } finally {
        busyRef.current = false;
        if (mountedRef.current) setDecoding(false);
      }
    },
    [copy, revokeUrl]
  );

  const handleFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (files && files.length > 0) {
        void addFiles(files);
      }
      e.target.value = '';
    },
    [addFiles]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragging(false);
      if (busyRef.current) return;
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        void addFiles(e.dataTransfer.files);
      }
    },
    [addFiles]
  );

  const updateRole = useCallback((uid: string, role: AssemblerRoleChoice) => {
    if (busyRef.current) return;
    setActionError(null);
    setStatusNote(null);
    setRows((prev) =>
      prev.map((row) =>
        row.uid === uid ? { ...row, assignment: { ...row.assignment, role } } : row
      )
    );
  }, []);

  const updateSide = useCallback((uid: string, side: PartSide) => {
    if (busyRef.current) return;
    setActionError(null);
    setStatusNote(null);
    setRows((prev) =>
      prev.map((row) =>
        row.uid === uid ? { ...row, assignment: { ...row.assignment, side } } : row
      )
    );
  }, []);

  const removeRow = useCallback(
    (uid: string) => {
      if (busyRef.current) return;
      setActionError(null);
      setStatusNote(null);
      setRows((prev) => {
        const target = prev.find((r) => r.uid === uid);
        if (target) revokeUrl(target.previewUrl);
        return prev.filter((r) => r.uid !== uid);
      });
    },
    [revokeUrl]
  );

  const clearRows = useCallback(() => {
    if (busyRef.current) return;
    setActionError(null);
    setStatusNote(null);
    setRows((prev) => {
      for (const r of prev) revokeUrl(r.previewUrl);
      return [];
    });
  }, [revokeUrl]);

  const runAssembly = useCallback(async () => {
    return assembleRigFromLayers({
      characterName,
      layers: rows,
      encodeCrop: encodeRgbaCropToPng,
      encodeAvatar: (rgba, w, h, bounds) => buildAvatarPng(rgba, w, h, bounds, 256),
    });
  }, [characterName, rows]);

  const handleDownloadZip = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setActionError(null);
    setStatusNote(null);
    setWorking(true);
    try {
      const assembled = await runAssembly();
      if (!mountedRef.current) return;
      const zipBlob = writeZip(assembled.entries);
      const fileName = `${assembled.summary.packId}.zip`;
      downloadZipBlob(zipBlob, fileName);
      if (mountedRef.current) {
        setStatusNote(copy.downloadedToast(fileName));
      }
    } catch (err) {
      if (mountedRef.current) {
        setActionError(formatError(err, copy));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  }, [runAssembly, copy]);

  const handlePreview = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setActionError(null);
    setStatusNote(null);
    setWorking(true);
    try {
      const assembled = await runAssembly();
      if (!mountedRef.current) return;
      const localEntries = zipEntriesToLocalFiles(assembled.entries);
      const packs = parseLocalCharacterFiles(localEntries, {
        sourceId: `assembler:${assembled.summary.packId}:${Date.now()}`,
        label: `${assembled.summary.packId}.zip`,
        reservedIds,
        createObjectUrl: browserCreateObjectUrl,
        revokeObjectUrl: (url) => URL.revokeObjectURL(url),
      });
      commitPreviewPacksIfMounted(() => mountedRef.current, packs, onCommit, onClose);
    } catch (err) {
      if (mountedRef.current) {
        setActionError(formatError(err, copy));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setWorking(false);
    }
  }, [runAssembly, reservedIds, onCommit, onClose, copy]);

  const isBusy = decoding || working;
  const displayedError = actionError ?? validation.error;
  const canSubmit = !isBusy && rows.length > 0 && !validation.error;

  return (
    <PromptDialog titleId={titleId} descriptionId={descId} onClose={onClose} widthPx={720}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 shrink-0" style={{ color: 'var(--md-sys-color-primary)' }} />
            <h2
              id={titleId}
              className="text-[14.5px] font-semibold truncate"
              style={{ color: 'var(--md-sys-color-on-surface)' }}
            >
              {copy.title}
            </h2>
          </div>
          <p
            id={descId}
            className="text-[11.5px] mt-0.5 leading-snug"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            {copy.subtitle}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={copy.cancel}
          className="md3-interactive w-7 h-7 rounded-full inline-flex items-center justify-center shrink-0 cursor-pointer"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface-variant)',
          }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Character name */}
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={`${titleId}-name`}
            className="text-[11.5px] font-medium"
            style={{ color: 'var(--md-sys-color-on-surface)' }}
          >
            {copy.characterNameLabel}
          </label>
          <span
            className="text-[10.5px] font-mono"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            {copy.packIdPreview(packId)}
          </span>
        </div>
        <input
          id={`${titleId}-name`}
          type="text"
          disabled={isBusy}
          value={characterName}
          onChange={(e) => setCharacterName(e.target.value)}
          placeholder={copy.characterNamePlaceholder}
          className="h-8 px-2.5 rounded-lg text-[12px] outline-none disabled:opacity-60"
          style={{
            background: 'var(--md-sys-color-surface-container-lowest)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        />
      </div>

      {/* Dropzone */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.webp,image/png,image/webp"
        multiple
        data-testid="layer-assembler-file-input"
        className="hidden"
        onChange={handleFileChange}
      />
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className="rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-colors"
        style={{
          background: dragging
            ? 'var(--md-sys-color-primary-container)'
            : 'var(--md-sys-color-surface-container)',
          border: `1.5px dashed ${
            dragging ? 'var(--md-sys-color-primary)' : 'var(--md-sys-color-outline-variant)'
          }`,
        }}
      >
        <div className="min-w-0">
          <div className="text-[12px] font-medium" style={{ color: 'var(--md-sys-color-on-surface)' }}>
            {copy.dropzoneTitle}
          </div>
          <div
            className="text-[10.5px] leading-snug mt-0.5"
            style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
          >
            {copy.dropzoneHint}
          </div>
        </div>
        <button
          type="button"
          disabled={decoding || working}
          onClick={() => fileInputRef.current?.click()}
          className="md3-interactive h-8 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60"
          style={{
            background: 'var(--md-sys-color-surface-container-lowest)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {decoding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
          <span>{decoding ? copy.decoding : copy.pickFiles}</span>
        </button>
      </div>

      {/* Layer list */}
      <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--md-sys-color-on-surface-variant)' }}>
        <span>{copy.layerCount(activeRows.length, rows.length)}</span>
        {rows.length > 0 && (
          <button
            type="button"
            disabled={working || decoding}
            onClick={clearRows}
            className="underline cursor-pointer disabled:opacity-50"
          >
            {copy.clearAll}
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <div
          className="rounded-xl px-3 py-5 text-center text-[11.5px]"
          style={{
            background: 'var(--md-sys-color-surface-container-lowest)',
            color: 'var(--md-sys-color-on-surface-variant)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {copy.noFilesHint}
        </div>
      ) : (
        <div
          className="rounded-xl overflow-auto max-h-[260px]"
          style={{
            background: 'var(--md-sys-color-surface-container-lowest)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr
                style={{
                  background: 'var(--md-sys-color-surface-container)',
                  color: 'var(--md-sys-color-on-surface-variant)',
                }}
              >
                <th className="py-1.5 px-2 font-medium">{copy.colLayer}</th>
                <th className="py-1.5 px-2 font-medium">{copy.colSize}</th>
                <th className="py-1.5 px-2 font-medium">{copy.colRole}</th>
                <th className="py-1.5 px-2 font-medium">{copy.colSide}</th>
                <th className="py-1.5 px-1 w-8" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isIgnored = row.assignment.role === ASSEMBLER_IGNORE_ROLE;
                const isMismatch =
                  !isIgnored &&
                  expectedDims !== null &&
                  (row.width !== expectedDims.width || row.height !== expectedDims.height);
                return (
                  <tr
                    key={row.uid}
                    style={{
                      borderTop: '1px solid var(--md-sys-color-outline-variant)',
                      opacity: isIgnored ? 0.55 : 1,
                    }}
                  >
                    <td className="py-1.5 px-2">
                      <div className="flex items-center gap-2 min-w-[140px] max-w-[200px]">
                        <img
                          src={row.previewUrl}
                          alt={row.fileName}
                          className="w-7 h-7 rounded object-contain shrink-0"
                          style={{
                            background: 'repeating-conic-gradient(rgba(128,128,128,0.16) 0% 25%, transparent 0% 50%) 50% / 8px 8px',
                            border: '1px solid var(--md-sys-color-outline-variant)',
                          }}
                        />
                        <span className="truncate" title={row.fileName} style={{ color: 'var(--md-sys-color-on-surface)' }}>
                          {row.fileName}
                        </span>
                      </div>
                    </td>
                    <td className="py-1.5 px-2 whitespace-nowrap">
                      <span
                        className="inline-flex items-center px-1.5 py-0.5 rounded font-mono text-[10.5px]"
                        style={
                          isMismatch
                            ? {
                                background: 'var(--md-sys-color-error-container)',
                                color: 'var(--md-sys-color-on-error-container)',
                              }
                            : {
                                background: 'var(--md-sys-color-surface-container)',
                                color: 'var(--md-sys-color-on-surface-variant)',
                              }
                        }
                        title={isMismatch ? copy.mismatchBadge : undefined}
                      >
                        {row.width}×{row.height}
                      </span>
                    </td>
                    <td className="py-1.5 px-2">
                      <select
                        aria-label={`${copy.colRole} ${row.fileName}`}
                        disabled={isBusy}
                        value={row.assignment.role}
                        onChange={(e) => updateRole(row.uid, e.target.value as AssemblerRoleChoice)}
                        className="h-7 px-1.5 rounded-md text-[11px] max-w-[180px] disabled:opacity-60"
                        style={{
                          background: 'var(--md-sys-color-surface)',
                          color: 'var(--md-sys-color-on-surface)',
                          border: '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        <option value={ASSEMBLER_IGNORE_ROLE}>{copy.ignoreOption}</option>
                        {ASSEMBLER_ROLE_GROUPS.map((group) => (
                          <optgroup key={group.key} label={copy.groupLabels[group.key]}>
                            {group.roles.map((role) => (
                              <option key={role} value={role}>
                                {role}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 px-2">
                      <select
                        aria-label={`${copy.colSide} ${row.fileName}`}
                        value={row.assignment.side}
                        disabled={isIgnored || isBusy}
                        onChange={(e) => updateSide(row.uid, e.target.value as PartSide)}
                        className="h-7 px-1.5 rounded-md text-[11px] disabled:opacity-60"
                        style={{
                          background: 'var(--md-sys-color-surface)',
                          color: 'var(--md-sys-color-on-surface)',
                          border: '1px solid var(--md-sys-color-outline-variant)',
                        }}
                      >
                        <option value="C">{copy.sideCenter}</option>
                        <option value="L">{copy.sideLeft}</option>
                        <option value="R">{copy.sideRight}</option>
                      </select>
                    </td>
                    <td className="py-1.5 px-1 text-right">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => removeRow(row.uid)}
                        aria-label={`${copy.removeLayer} ${row.fileName}`}
                        className="w-6 h-6 rounded-full inline-flex items-center justify-center cursor-pointer hover:opacity-80 disabled:opacity-40"
                        style={{ color: 'var(--md-sys-color-on-surface-variant)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Validation error */}
      {displayedError && (
        <div
          role="alert"
          className="rounded-lg px-2.5 py-2 text-[11px] flex items-start gap-2"
          style={{
            background: 'var(--md-sys-color-error-container)',
            color: 'var(--md-sys-color-on-error-container)',
          }}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="break-words">{displayedError}</span>
        </div>
      )}

      {/* Non-blocking warnings */}
      {!displayedError && validation.warnings.length > 0 && (
        <div
          className="rounded-lg px-2.5 py-1.5 text-[10.5px] flex flex-col gap-0.5"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface-variant)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          <span className="font-semibold" style={{ color: 'var(--md-sys-color-on-surface)' }}>
            {copy.warningsTitle}
          </span>
          {validation.warnings.map((w, idx) => (
            <span key={`${w.code}-${w.partId ?? idx}`}>{formatWarning(w, copy)}</span>
          ))}
        </div>
      )}

      {/* Status note (e.g. after downloading ZIP) */}
      {statusNote && !displayedError && (
        <div
          className="rounded-lg px-2.5 py-1.5 text-[11px]"
          style={{
            background: 'var(--md-sys-color-primary-container)',
            color: 'var(--md-sys-color-on-primary-container)',
          }}
        >
          {statusNote}
        </div>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          className="md3-interactive h-8 px-3.5 rounded-full text-[11.5px] font-medium cursor-pointer"
          style={{
            background: 'var(--md-sys-color-surface-container)',
            color: 'var(--md-sys-color-on-surface)',
          }}
        >
          {copy.cancel}
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => void handleDownloadZip()}
          className="md3-interactive h-8 px-3.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          style={{
            background: 'var(--md-sys-color-surface-container-lowest)',
            color: 'var(--md-sys-color-on-surface)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          <span>{working ? copy.working : copy.downloadZip}</span>
        </button>
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() => void handlePreview()}
          className="md3-interactive h-8 px-4 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          style={{
            background: 'var(--md-sys-color-primary)',
            color: 'var(--md-sys-color-on-primary)',
          }}
        >
          {working ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
          <span>{working ? copy.working : copy.previewInStudio}</span>
        </button>
      </div>
    </PromptDialog>
  );
}
