import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Search, X } from 'lucide-react';
import { ProfileApi } from '../../api/profile';
import { trackProps, type UiElementId } from '../../lib/analytics/analytics';

type City = { placeId: string; label: string };

interface Props {
  id: string;
  label: string;
  badge?: ReactNode;
  value: string;
  onSelect: (city: City) => void | Promise<void>;
  onClear: () => void;
  element: UiElementId;
}

/** Keep typed queries out of the saved form. Only choosing a city or explicitly clearing changes it. */
export function CitySearch({ id, label, value, onSelect, onClear, badge, element }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [results, setResults] = useState<City[]>([]);
  const [active, setActive] = useState(-1);
  const [message, setMessage] = useState('');
  const [resolving, setResolving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const listId = id + '-results';

  useEffect(() => {
    const q = draft?.trim() ?? '';
    if (q.length < 2 || q === value) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      setMessage('Searching…');
      try {
        const places = await ProfileApi.searchPlaces(q);
        if (!current) return;
        setResults(places);
        setMessage(places.length ? '' : 'No cities found. Try another spelling.');
      } catch {
        if (current) setMessage('Place search is unavailable. Please try again.');
      }
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [draft, value]);

  const edit = (next: string | null) => {
    setDraft(next);
    setResults([]);
    setActive(-1);
    setMessage(next && next.trim().length < 2 ? 'Type at least two letters.' : '');
  };

  const choose = async (city: City) => {
    edit(null);
    input.current?.blur();
    try {
      const pending = onSelect(city);
      if (pending) {
        setResolving(true);
        await pending;
      }
    } catch {
      setMessage('Could not load that place. Please pick it again.');
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="relative min-w-0 space-y-1.5">
      <div className="flex min-h-7 items-center justify-between gap-1.5">
        <label htmlFor={id} className="text-xs font-semibold text-text-secondary">{label}</label>
        {draft === null && badge}
      </div>
      <div className="flex items-center rounded-xl bg-surface border border-border focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/10">
        <Search className="w-4 h-4 ml-3 shrink-0 text-accent" aria-hidden />
        <input
          id={id}
          ref={input}
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={results.length ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? listId + '-' + active : undefined}
          value={draft ?? value}
          autoComplete="off"
          readOnly={resolving}
          maxLength={100}
          placeholder="Search city"
          className="min-w-0 flex-1 h-11 px-2 bg-transparent text-sm text-text outline-none focus:placeholder-transparent"
          onFocus={(event) => event.target.select()}
          onChange={(event) => edit(event.target.value)}
          onBlur={() => edit(null)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              input.current?.blur();
            } else if (event.key === 'Enter' && results[active]) {
              event.preventDefault();
              document.getElementById(listId + '-' + active)?.click();
            } else if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
              event.preventDefault();
              const step = event.key === 'ArrowDown' ? 1 : -1;
              const next = active < 0 && step < 0 ? results.length - 1 : (active + step + results.length) % results.length;
              setActive(next);
              document.getElementById(listId + '-' + next)?.scrollIntoView?.({ block: 'nearest' });
            }
          }}
        />
        {value && (
          <button
            type="button"
            aria-label={'Clear ' + label.toLowerCase()}
            {...trackProps(element)}
            className="w-11 h-11 shrink-0 rounded-xl text-text-secondary grid place-items-center hover:bg-surface-hover"
            disabled={resolving}
            onClick={() => { edit(null); onClear(); }}
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        )}
      </div>
      {results.length > 0 && (
        <div id={listId} role="listbox" aria-label={label}
          className="absolute z-20 left-0 right-0 rounded-xl bg-surface-card text-text border border-border shadow-lg max-h-[min(15rem,40dvh)] overflow-auto">
          {results.map((city, i) => (
            <button
              key={city.placeId}
              id={listId + '-' + i}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={active === i}
              className="block w-full text-left px-3 py-3 text-sm hover:bg-accent/10 aria-selected:bg-accent/10 break-words"
              {...trackProps(element)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => void choose(city)}
            >
              {city.label}
            </button>
          ))}
        </div>
      )}
      {(resolving || message) && <p role="status" className="text-xs text-text-secondary">{resolving ? 'Loading place…' : message}</p>}
    </div>
  );
}
