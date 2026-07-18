import { Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export default function GraphSearchBox({
  query,
  onQueryChange,
  results = [],
  onSelect,
  placeholder,
  noResultsLabel,
  resultCountLabel,
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const visible = results.slice(0, 8);

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, visible.length - 1)));
  }, [visible.length, query]);

  const select = (result) => {
    if (!result) return;
    onSelect(result);
    setOpen(false);
  };

  const handleKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.min(visible.length - 1, index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => Math.max(0, index - 1));
    } else if (event.key === 'Enter' && open && visible.length) {
      event.preventDefault();
      select(visible[activeIndex]);
    } else if (event.key === 'Escape') {
      setOpen(false);
    }
  };

  return (
    <div className="fog-search graph-search" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <Search size={13} />
      <input
        value={query}
        onChange={(event) => { onQueryChange(event.target.value); setOpen(true); setActiveIndex(0); }}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={open && Boolean(query.trim())}
        aria-autocomplete="list"
      />
      {query && <button type="button" className="graph-search-clear" onMouseDown={(event) => event.preventDefault()} onClick={() => { onQueryChange(''); setOpen(false); }} aria-label="Clear"><X size={12} /></button>}
      {open && query.trim() && <div className="graph-search-results" role="listbox">
        <div className="graph-search-count">{resultCountLabel}</div>
        {visible.map((result, index) => <button
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          key={result.id}
          className={index === activeIndex ? 'active' : ''}
          onMouseEnter={() => setActiveIndex(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => select(result)}
        >
          <span><strong>{result.title}</strong>{result.meta && <em>{result.meta}</em>}</span>
          {result.subtitle && <small>{result.subtitle}</small>}
        </button>)}
        {!visible.length && <div className="graph-search-empty">{noResultsLabel}</div>}
      </div>}
    </div>
  );
}
