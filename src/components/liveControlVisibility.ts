const listeners = new WeakMap<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

/** A focused control can still receive arrow keys after scrolling out of its panel. */
export function observeLiveControl(element: HTMLElement, onChange: (visibleOrFocused: boolean) => void) {
  if (typeof IntersectionObserver === 'undefined') {
    onChange(true);
    return;
  }
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
  });
  let inView = false;
  let focusWithin = element.contains(element.ownerDocument.activeElement);
  let last: boolean | undefined;
  const update = () => {
    const live = inView || focusWithin;
    if (live === last) return;
    last = live;
    onChange(live);
  };
  const onFocusIn = () => {
    focusWithin = true;
    update();
  };
  const onFocusOut = (event: FocusEvent) => {
    // Moving between buttons inside the direction pad keeps both axes live.
    focusWithin = element.contains(event.relatedTarget as Node | null);
    update();
  };
  element.addEventListener('focusin', onFocusIn);
  element.addEventListener('focusout', onFocusOut);
  listeners.set(element, (visible) => {
    inView = visible;
    update();
  });
  observer.observe(element);
  if (focusWithin) update();
  return () => {
    element.removeEventListener('focusin', onFocusIn);
    element.removeEventListener('focusout', onFocusOut);
    listeners.delete(element);
    observer?.unobserve(element);
  };
}
