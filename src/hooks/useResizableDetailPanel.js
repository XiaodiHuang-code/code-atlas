import { useCallback, useEffect, useRef, useState } from 'react';

const DEFAULT_WIDTH = 360;
const MIN_WIDTH = 270;
const MAX_WIDTH = 760;
const COLLAPSE_THRESHOLD = 185;

function storedWidth(storageKey) {
  try {
    const value = Number(localStorage.getItem(storageKey));
    return Number.isFinite(value) ? Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, value)) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

export function useResizableDetailPanel({
  storageKey = 'code-atlas-graph-detail-width',
  onCollapse,
  containerRef,
}) {
  const [width, setWidth] = useState(() => storedWidth(storageKey));
  const dragRef = useRef(null);

  useEffect(() => {
    try { localStorage.setItem(storageKey, String(Math.round(width))); } catch { /* local preference only */ }
  }, [storageKey, width]);

  useEffect(() => () => document.body.classList.remove('resizing-graph-detail'), []);

  const maximumWidth = useCallback(() => {
    const available = (containerRef?.current?.clientWidth || MAX_WIDTH + 360) - 320;
    return Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, available));
  }, [containerRef]);

  const finishResize = useCallback((event) => {
    if (!dragRef.current) return;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
    } catch { /* pointer capture may already be released by the browser */ }
    dragRef.current = null;
    document.body.classList.remove('resizing-graph-detail');
  }, []);

  const separatorProps = {
    role: 'separator',
    tabIndex: 0,
    'aria-orientation': 'vertical',
    'aria-valuemin': MIN_WIDTH,
    'aria-valuemax': MAX_WIDTH,
    'aria-valuenow': Math.round(width),
    onDoubleClick: () => setWidth(DEFAULT_WIDTH),
    onPointerDown: (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: width };
      document.body.classList.add('resizing-graph-detail');
    },
    onPointerMove: (event) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const requested = drag.startWidth + drag.startX - event.clientX;
      if (requested <= COLLAPSE_THRESHOLD) {
        dragRef.current = null;
        document.body.classList.remove('resizing-graph-detail');
        onCollapse?.();
        return;
      }
      setWidth(Math.min(maximumWidth(), Math.max(MIN_WIDTH, requested)));
    },
    onPointerUp: finishResize,
    onPointerCancel: finishResize,
    onLostPointerCapture: () => {
      dragRef.current = null;
      document.body.classList.remove('resizing-graph-detail');
    },
    onKeyDown: (event) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setWidth((current) => Math.min(maximumWidth(), current + 24));
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (width <= MIN_WIDTH) onCollapse?.();
        else setWidth((current) => Math.max(MIN_WIDTH, current - 24));
      } else if (event.key === 'Home') {
        event.preventDefault();
        setWidth(DEFAULT_WIDTH);
      }
    },
  };

  return { width, separatorProps };
}
