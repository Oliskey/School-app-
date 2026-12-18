import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search } from 'lucide-react';

/**
 * App-wide native-select replacement.
 *
 * Keeps the original <select> in the DOM so existing React state, validation,
 * form submission and change handlers continue to work. The native picker is
 * opened only through this accessible, touch-friendly overlay.
 */
type Choice = { value: string; label: string; disabled: boolean; group?: string };

const getChoices = (select: HTMLSelectElement): Choice[] => {
  const choices: Choice[] = [];
  Array.from(select.children).forEach((child) => {
    if (child instanceof HTMLOptGroupElement) {
      Array.from(child.children).forEach((option) => {
        if (option instanceof HTMLOptionElement) choices.push({
          value: option.value, label: option.label || option.textContent || '',
          disabled: option.disabled || child.disabled, group: child.label
        });
      });
    } else if (child instanceof HTMLOptionElement) {
      choices.push({ value: child.value, label: child.label || child.textContent || '', disabled: child.disabled });
    }
  });
  return choices;
};

const CustomSelectLayer: React.FC = () => {
  const [active, setActive] = useState<HTMLSelectElement | null>(null);
  const [choices, setChoices] = useState<Choice[]>([]);
  const [query, setQuery] = useState('');
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [focusedIndex, setFocusedIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setActive(null);
    setChoices([]);
    setQuery('');
    setRect(null);
  }, []);

  const open = useCallback((select: HTMLSelectElement) => {
    if (select.disabled || select.multiple || select.size > 1 || !select.options.length) return;
    const nextChoices = getChoices(select);
    if (!nextChoices.length) return;
    setActive(select);
    setChoices(nextChoices);
    setQuery('');
    const selectedIndex = nextChoices.findIndex((choice) => choice.value === select.value);
    setFocusedIndex(selectedIndex >= 0 ? selectedIndex : 0);
    setRect(select.getBoundingClientRect());
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      const select = target?.closest('select') as HTMLSelectElement | null;
      if (!select) return;
      if (select.disabled || select.multiple || select.size > 1) return;
      event.preventDefault();
      event.stopPropagation();
      open(select);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const select = target?.closest('select') as HTMLSelectElement | null;
      if (!select || select.disabled || select.multiple || select.size > 1) return;
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        open(select);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const visible = choices.filter((choice) => choice.label.toLowerCase().includes(query.toLowerCase()));
  const choose = (choice: Choice) => {
    if (!active || choice.disabled) return;
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
    setter?.call(active, choice.value);
    active.dispatchEvent(new Event('input', { bubbles: true }));
    active.dispatchEvent(new Event('change', { bubbles: true }));
    active.focus({ preventScroll: true });
    close();
  };

  useEffect(() => {
    if (!active) return;
    const update = () => setRect(active.getBoundingClientRect());
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close(); }
      if (event.key === 'ArrowDown') { event.preventDefault(); setFocusedIndex((i) => Math.min(visible.length - 1, i + 1)); }
      if (event.key === 'ArrowUp') { event.preventDefault(); setFocusedIndex((i) => Math.max(0, i - 1)); }
      if (event.key === 'Enter') { event.preventDefault(); const choice = visible[focusedIndex]; if (choice && !choice.disabled) choose(choice); }
    };
    const onOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (active.contains(target)) return;
      close();
    };
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onOutside, true);
    if (choices.length > 8) requestAnimationFrame(() => searchRef.current?.focus());
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onOutside, true);
    };
  });

  if (!active || !rect || typeof document === 'undefined') return null;

  const narrow = window.innerWidth < 640;
  const maxHeight = Math.min(360, Math.floor(window.innerHeight * 0.62));
  const below = window.innerHeight - rect.bottom;
  const placeAbove = below < Math.min(maxHeight, 220) && rect.top > below;
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - Math.max(rect.width, 280) - 12));
  const width = Math.min(Math.max(rect.width, 280), window.innerWidth - 24);

  return createPortal(
    <div className="oliskey-select-root" style={{ position: 'fixed', inset: 0, zIndex: 100000 }}>
      <button aria-label="Close options" onClick={close} className="absolute inset-0 bg-slate-950/20 backdrop-blur-[1px]" />
      <section
        ref={panelRef}
        role="listbox"
        aria-label={active.getAttribute('aria-label') || active.name || 'Choose an option'}
        className={`oliskey-select-panel absolute overflow-hidden rounded-2xl border shadow-2xl ${narrow ? 'max-w-none' : ''}`}
        style={{
          left: narrow ? 12 : left,
          width: narrow ? 'calc(100vw - 24px)' : width,
          maxHeight,
          top: narrow ? 'auto' : placeAbove ? undefined : Math.min(rect.bottom + 8, window.innerHeight - maxHeight - 12),
          bottom: narrow ? 12 : placeAbove ? window.innerHeight - rect.top + 8 : undefined
        }}
      >
        {choices.length > 8 && (
          <div className="oliskey-select-search flex items-center gap-2 px-4 py-3 border-b">
            <Search size={17} className="shrink-0 opacity-50" />
            <input ref={searchRef} value={query} onChange={(event) => { setQuery(event.target.value); setFocusedIndex(0); }}
              placeholder="Search options..." className="w-full bg-transparent outline-none text-sm" />
          </div>
        )}
        <div className="max-h-[min(55vh,320px)] overflow-y-auto overscroll-contain py-1">
          {visible.length ? visible.map((choice, index) => {
            const selected = active.value === choice.value;
            return (
              <button key={`${choice.value}-${index}`} type="button" role="option" aria-selected={selected}
                disabled={choice.disabled} onMouseEnter={() => setFocusedIndex(index)} onClick={() => choose(choice)}
                className={`oliskey-select-option flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${selected ? 'is-selected font-semibold' : ''} ${focusedIndex === index ? 'is-focused' : ''}`}>
                <span className="min-w-0">
                  {choice.group && <span className="block text-[10px] uppercase tracking-wider opacity-50 mb-0.5">{choice.group}</span>}
                  {choice.label || <span className="opacity-40">No selection</span>}
                </span>
                {selected && <Check size={18} className="shrink-0" />}
              </button>
            );
          }) : <p className="px-4 py-6 text-center text-sm opacity-60">No matching options</p>}
        </div>
      </section>
      <style>{`
        .oliskey-select-panel { background: #fff; color: #172033; border-color: #e5e7eb; animation: oliskeySelectIn .16s ease-out; }
        .oliskey-select-search { border-color: #eef0f4; color: #172033; }
        .oliskey-select-option { color: #263247; min-height: 48px; }
        .oliskey-select-option.is-focused, .oliskey-select-option:hover { background: #f4f6ff; }
        .oliskey-select-option.is-selected { color: #4338ca; background: #eef2ff; }
        html.dark .oliskey-select-panel, .dark .oliskey-select-panel { background: #202635; color: #f8fafc; border-color: #374151; }
        html.dark .oliskey-select-search, .dark .oliskey-select-search { border-color: #374151; color: #f8fafc; }
        html.dark .oliskey-select-option, .dark .oliskey-select-option { color: #e5e7eb; }
        html.dark .oliskey-select-option.is-focused, html.dark .oliskey-select-option:hover, .dark .oliskey-select-option.is-focused, .dark .oliskey-select-option:hover { background: #30394b; }
        html.dark .oliskey-select-option.is-selected, .dark .oliskey-select-option.is-selected { color: #c7d2fe; background: #3730a3; }
        @keyframes oliskeySelectIn { from { opacity: 0; transform: translateY(5px) scale(.99); } to { opacity: 1; transform: translateY(0) scale(1); } }
        @media (prefers-reduced-motion: reduce) { .oliskey-select-panel { animation: none; } }
      `}</style>
    </div>,
    document.body
  );
};

export default CustomSelectLayer;
