import { useState, type KeyboardEvent } from 'react';
import { Plus, X } from 'lucide-react';
import {
  MAX_TAGS_PER_LINK,
  MAX_TAG_LENGTH,
  normalizeTag,
} from '../utils/urlUtils';

interface TagInputProps {
  id: string;
  tags: string[];
  onChange: (nextTags: string[]) => void;
  suggestions?: string[];
  label?: string;
}

export function TagInput({
  id,
  tags,
  onChange,
  suggestions = [],
  label = 'Tags / categories',
}: TagInputProps) {
  const [draft, setDraft] = useState('');

  const addTag = (raw: string) => {
    const cleaned = normalizeTag(raw);
    if (!cleaned) return;
    if (tags.length >= MAX_TAGS_PER_LINK) return;
    if (tags.some((t) => t.toLowerCase() === cleaned.toLowerCase())) {
      setDraft('');
      return;
    }
    onChange([...tags, cleaned]);
    setDraft('');
  };

  const removeTag = (target: string) => {
    onChange(tags.filter((t) => t !== target));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTag(draft);
    } else if (event.key === 'Backspace' && !draft && tags.length > 0) {
      removeTag(tags[tags.length - 1]);
    }
  };

  const unusedSuggestions = suggestions
    .filter((s) => !tags.some((t) => t.toLowerCase() === s.toLowerCase()))
    .slice(0, 6);

  return (
    <div>
      <label
        htmlFor={id}
        className="flex items-baseline justify-between text-sm font-medium text-zinc-800 dark:text-zinc-200"
      >
        <span>{label}</span>
        <span className="text-xs font-normal text-zinc-400 tabular-nums dark:text-zinc-500">
          {tags.length}/{MAX_TAGS_PER_LINK} · Optional
        </span>
      </label>

      <div className="mt-1.5 flex min-h-11 flex-wrap items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-blue-600 dark:border-zinc-800 dark:bg-zinc-950">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2 py-1 text-xs font-medium text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
          >
            <span>{tag}</span>
            <button
              type="button"
              onClick={() => removeTag(tag)}
              aria-label={`Remove tag ${tag}`}
              className="rounded text-zinc-400 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-600 dark:hover:text-zinc-100"
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        ))}

        {tags.length < MAX_TAGS_PER_LINK && (
          <div className="flex min-w-[140px] flex-1 items-center gap-1">
            <input
              id={id}
              type="text"
              maxLength={MAX_TAG_LENGTH}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                tags.length === 0
                  ? 'e.g. marketing, docs, launch'
                  : 'Add another tag...'
              }
              className="h-7 min-w-0 flex-1 bg-transparent px-1 text-sm text-zinc-950 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            {draft.trim() && (
              <button
                type="button"
                onClick={() => addTag(draft)}
                aria-label="Add tag"
                className="inline-flex h-7 items-center gap-1 rounded-md bg-zinc-900 px-2 text-xs font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                <Plus className="h-3 w-3" aria-hidden="true" />
                <span>Add</span>
              </button>
            )}
          </div>
        )}
      </div>

      {unusedSuggestions.length > 0 && tags.length < MAX_TAGS_PER_LINK && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-zinc-400 dark:text-zinc-500">
            Existing:
          </span>
          {unusedSuggestions.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={() => addTag(tag)}
              className="rounded-md border border-zinc-200 px-2 py-0.5 text-xs text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
            >
              + {tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
