import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowLeft, ArrowUp, Check, ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { EmptyState, ProgressBar, Spinner } from '../components/ui';
import { Modal, useConfirm } from '../components/Modal';
import { useToast } from '../components/Toast';
import {
  addBufferPlan,
  addItem,
  addSection,
  createChecklist,
  deleteChecklist,
  deleteItem,
  deleteSection,
  dismissBufferPlanOffer,
  moveItem,
  moveSection,
  toggleChip,
  toggleItem,
  updateChecklist,
  updateItem,
  updateSection,
  useBufferPlanOffer,
  useChecklist,
  useChecklists,
  type ItemEdit,
  type SectionEdit,
} from '../db/checklists';
import { BUFFER_PLAN_ID } from '../checklists/bufferPlan';
import {
  WHO_LABEL,
  chipsText,
  itemTally,
  parseChips,
  tally,
  type Checklist,
  type ChecklistItem,
  type ChecklistItemKind,
  type ChecklistSection,
  type ChecklistWho,
  type Tally,
} from '../checklists/model';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const ofText = (t: Tally) => `${t.done} of ${t.total}`;

/** Checklists: plans to work through, a tick at a time, on every device. */
export function Checklists() {
  const lists = useChecklists();
  const offer = useBufferPlanOffer();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');

  const create = async (e: FormEvent) => {
    e.preventDefault();
    navigate(`/checklists/${await createChecklist(title)}`);
  };

  if (!lists) return <Spinner />;
  return (
    <div className="page-frame max-w-2xl">
      <header className="page-intro">
        <h1 className="page-title">Checklists</h1>
        <p className="mt-2 text-sm text-ink-2">Plans to work through, one tick at a time. They're on every device.</p>
      </header>

      {offer && (
        <section className="panel mb-5 p-4" aria-label="Your three-month buffer plan">
          <p className="font-medium text-ink">Your three-month buffer plan</p>
          <p className="mt-1 text-sm text-ink-2">Everything to make in December so posting runs itself from January to March 2027.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary"
              onClick={async () => {
                await addBufferPlan();
                navigate(`/checklists/${BUFFER_PLAN_ID}`);
              }}
            >
              <ListChecks size={16} /> Add the buffer plan
            </button>
            <button type="button" className="btn-ghost" onClick={() => void dismissBufferPlanOffer()}>
              Not now
            </button>
          </div>
        </section>
      )}

      {lists.length > 0 ? (
        <ul className="space-y-2" aria-label="Your checklists">
          {lists.map(({ checklist, tally: t }) => (
            <li key={checklist.id}>
              <Link to={`/checklists/${checklist.id}`} className="block rounded-xl border border-line bg-card p-4 transition-colors hover:border-accent/50">
                <span className="flex items-baseline gap-3">
                  <span className="min-w-0 flex-1 font-medium text-ink">{checklist.title}</span>
                  <span className={`shrink-0 text-sm tabular-nums ${t.total && t.done === t.total ? 'text-polished' : 'text-muted'}`}>{ofText(t)}</span>
                </span>
                <span className="mt-2 block">
                  <ProgressBar value={t.total ? t.done / t.total : 0} tone={t.total && t.done === t.total ? 'polished' : 'accent'} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        !offer && <EmptyState title="No checklists yet">Make one below for any plan you want to work through.</EmptyState>
      )}

      <form onSubmit={create} className="mt-6 flex gap-2">
        <label htmlFor="new-checklist" className="sr-only">
          New checklist name
        </label>
        <input id="new-checklist" className="input" placeholder="A new checklist…" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" className="btn shrink-0">
          <Plus size={16} /> New
        </button>
      </form>
    </div>
  );
}

type Editing =
  | { what: 'checklist' }
  | { what: 'section'; section?: ChecklistSection }
  | { what: 'item'; sectionId: string; item?: ChecklistItem }
  | null;

/** One checklist: tick things off; Edit to add, rename, reorder or remove. */
export function ChecklistPage() {
  const { id } = useParams();
  const data = useChecklist(id);
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [editMode, setEditMode] = useState(false);
  const [editing, setEditing] = useState<Editing>(null);

  if (data === undefined) return <Spinner />;
  if (data === null)
    return (
      <EmptyState title="This checklist isn't here" action={<Link to="/checklists" className="btn">All checklists</Link>}>
        It may have been removed on another device.
      </EmptyState>
    );

  const { checklist, items } = data;
  const all = tally(items);
  const complete = all.total > 0 && all.done === all.total;

  const removeWithUndo = async (message: string, remove: () => Promise<() => Promise<void>>) => {
    const undo = await remove();
    toast(message, { undo });
  };

  return (
    <div className="page-frame max-w-2xl">
      <Link to="/checklists" className="btn-ghost -ml-3 mb-3">
        <ArrowLeft size={16} /> Checklists
      </Link>
      <header className="mb-6">
        <div className="flex items-start gap-3">
          <h1 className="min-w-0 flex-1 font-serif text-3xl leading-tight text-ink md:text-4xl">{checklist.title}</h1>
          <button type="button" className={editMode ? 'btn-primary shrink-0' : 'btn shrink-0'} aria-pressed={editMode} onClick={() => setEditMode((v) => !v)}>
            {editMode ? (
              <>
                <Check size={16} /> Done
              </>
            ) : (
              <>
                <Pencil size={15} /> Edit
              </>
            )}
          </button>
        </div>
        {checklist.note && <p className="mt-2 text-sm text-ink-2">{checklist.note}</p>}
        <div className="mt-4">
          <div className="mb-1 flex justify-between text-sm text-ink-2">
            <span>{complete ? 'All done. Well done.' : `${ofText(all)} done`}</span>
            <span className="tabular-nums">{all.total ? Math.round((all.done / all.total) * 100) : 0}%</span>
          </div>
          <ProgressBar value={all.total ? all.done / all.total : 0} tone={complete ? 'polished' : 'accent'} />
        </div>
        {editMode && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className="btn" onClick={() => setEditing({ what: 'checklist' })}>
              <Pencil size={15} /> Name and note
            </button>
            <button
              type="button"
              className="btn-ghost text-seed"
              onClick={async () => {
                const ok = await confirm({
                  title: `Remove “${checklist.title}”?`,
                  message: `The checklist and its ${plural(items.length, 'item')} go from every device. You can undo straight after.`,
                  confirmLabel: 'Remove',
                  danger: true,
                });
                if (!ok) return;
                const undo = await deleteChecklist(checklist.id);
                navigate('/checklists');
                toast('Checklist removed', { undo });
              }}
            >
              <Trash2 size={15} /> Remove checklist
            </button>
          </div>
        )}
      </header>

      <div className="space-y-4">
        {checklist.sections.map((section, n) => (
          <SectionCard
            key={section.id}
            section={section}
            items={items.filter((i) => i.sectionId === section.id)}
            editMode={editMode}
            first={n === 0}
            last={n === checklist.sections.length - 1}
            onEdit={() => setEditing({ what: 'section', section })}
            onMove={(by) => void moveSection(checklist.id, section.id, by)}
            onDelete={() => void removeWithUndo('Section removed', () => deleteSection(checklist.id, section.id))}
            onAddItem={() => setEditing({ what: 'item', sectionId: section.id })}
            onEditItem={(item) => setEditing({ what: 'item', sectionId: section.id, item })}
            onDeleteItem={(item) => void removeWithUndo('Item removed', () => deleteItem(item.id))}
          />
        ))}
        {(editMode || !checklist.sections.length) && (
          <button type="button" className="btn w-full" onClick={() => setEditing({ what: 'section' })}>
            <Plus size={16} /> Add a section
          </button>
        )}
      </div>

      <Modal open={editing?.what === 'checklist'} onClose={() => setEditing(null)} title="Checklist">
        {editing?.what === 'checklist' && <ChecklistForm checklist={checklist} onDone={() => setEditing(null)} />}
      </Modal>
      <Modal open={editing?.what === 'section'} onClose={() => setEditing(null)} title={editing?.what === 'section' && editing.section ? 'Section' : 'New section'}>
        {editing?.what === 'section' && (
          <SectionForm
            section={editing.section}
            onSave={async (edit) => {
              if (editing.section) await updateSection(checklist.id, editing.section.id, edit);
              else await addSection(checklist.id, edit);
              setEditing(null);
            }}
          />
        )}
      </Modal>
      <Modal open={editing?.what === 'item'} onClose={() => setEditing(null)} title={editing?.what === 'item' && editing.item ? 'Item' : 'New item'}>
        {editing?.what === 'item' && (
          <ItemForm
            item={editing.item}
            onSave={async (edit) => {
              if (editing.item) await updateItem(editing.item.id, edit);
              else await addItem(checklist.id, editing.sectionId, edit);
              setEditing(null);
            }}
          />
        )}
      </Modal>
    </div>
  );
}

function SectionCard({
  section,
  items,
  editMode,
  first,
  last,
  onEdit,
  onMove,
  onDelete,
  onAddItem,
  onEditItem,
  onDeleteItem,
}: {
  section: ChecklistSection;
  items: ChecklistItem[];
  editMode: boolean;
  first: boolean;
  last: boolean;
  onEdit: () => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
  onAddItem: () => void;
  onEditItem: (item: ChecklistItem) => void;
  onDeleteItem: (item: ChecklistItem) => void;
}) {
  const t = tally(items);
  const complete = t.total > 0 && t.done === t.total;
  return (
    <section className="panel p-4" aria-label={section.title || 'Section'}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          {section.who && <p className="label mb-0.5">{WHO_LABEL[section.who]}</p>}
          <h2 className="font-medium text-ink">{section.title || 'Untitled section'}</h2>
          {section.note && <p className="mt-0.5 text-sm text-ink-2">{section.note}</p>}
        </div>
        {t.total > 0 && (
          <span className={`shrink-0 pt-0.5 text-sm tabular-nums ${complete ? 'text-polished' : 'text-muted'}`}>
            {complete && <Check size={14} className="mr-0.5 inline" aria-hidden />}
            {ofText(t)}
          </span>
        )}
      </div>
      {editMode && (
        <EditTools label={section.title || 'section'} first={first} last={last} onMove={onMove} onEdit={onEdit} onDelete={onDelete} className="mt-2" />
      )}

      {items.length > 0 && (
        <ul className="mt-3 space-y-1">
          {items.map((item, n) => (
            <ItemRow
              key={item.id}
              item={item}
              editMode={editMode}
              first={n === 0}
              last={n === items.length - 1}
              showCount={items.filter((i) => i.kind !== 'heading').length > 1}
              onEdit={() => onEditItem(item)}
              onDelete={() => onDeleteItem(item)}
            />
          ))}
        </ul>
      )}
      {editMode && (
        <button type="button" className="btn-ghost mt-2" onClick={onAddItem}>
          <Plus size={15} /> Add an item
        </button>
      )}
    </section>
  );
}

function ItemRow({
  item,
  editMode,
  first,
  last,
  showCount,
  onEdit,
  onDelete,
}: {
  item: ChecklistItem;
  editMode: boolean;
  first: boolean;
  last: boolean;
  /** The item's own "2 of 6", left out when the section's count already says it. */
  showCount: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const tools = editMode && (
    <EditTools label={item.title} first={first} last={last} onMove={(by) => void moveItem(item.id, by)} onEdit={onEdit} onDelete={onDelete} className={item.kind === 'task' ? 'pl-7' : '-ml-2'} />
  );
  const who = item.who && <span className="text-xs text-muted"> · {WHO_LABEL[item.who]}</span>;

  if (item.kind === 'heading') {
    return (
      <li className="pt-3">
        <h3 className="text-xs font-semibold tracking-wide text-ink-2 uppercase">{item.title}</h3>
        {item.note && <p className="text-sm text-muted">{item.note}</p>}
        {tools}
      </li>
    );
  }

  if (item.kind === 'chips') {
    const ticked = new Set(item.ticked ?? []);
    const t = itemTally(item);
    return (
      <li className="py-1.5">
        <p className="text-ink">
          {item.title}
          {who}
          {showCount && <span className="ml-2 text-xs text-muted tabular-nums">{ofText(t)}</span>}
        </p>
        {item.note && <p className="text-sm text-muted">{item.note}</p>}
        <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={item.title}>
          {(item.chips ?? []).map((chip) => {
            const on = ticked.has(chip);
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={on}
                aria-label={`${item.title} ${chip}`}
                onClick={() => void toggleChip(item.id, chip)}
                className={`min-h-9 min-w-9 rounded-full border px-2.5 text-sm tabular-nums transition-colors ${
                  on ? 'border-polished bg-polished text-paper' : 'border-line text-ink-2 hover:border-accent/60 hover:text-ink'
                }`}
              >
                {chip}
              </button>
            );
          })}
        </div>
        {tools}
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={!!item.done}
        onClick={() => void toggleItem(item.id)}
        className="-mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-xl px-2 py-2 text-left transition-colors hover:bg-paper-2"
      >
        <span
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors ${
            item.done ? 'border-polished bg-polished text-paper' : 'border-line'
          }`}
          aria-hidden
        >
          {item.done && <Check size={14} strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className={`block ${item.done ? 'text-muted line-through decoration-1' : 'text-ink'}`}>
            {item.title}
            {who}
          </span>
          {item.note && <span className="block text-sm text-muted">{item.note}</span>}
        </span>
      </button>
      {tools}
    </li>
  );
}

function EditTools({
  label,
  first,
  last,
  onMove,
  onEdit,
  onDelete,
  className = '',
}: {
  label: string;
  first: boolean;
  last: boolean;
  onMove: (by: -1 | 1) => void;
  onEdit: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const tool = 'btn-ghost min-h-9 px-2';
  return (
    <div className={`flex gap-0.5 ${className}`}>
      <button type="button" className={tool} disabled={first} onClick={() => onMove(-1)} aria-label={`Move ${label} up`}>
        <ArrowUp size={15} />
      </button>
      <button type="button" className={tool} disabled={last} onClick={() => onMove(1)} aria-label={`Move ${label} down`}>
        <ArrowDown size={15} />
      </button>
      <button type="button" className={tool} onClick={onEdit} aria-label={`Edit ${label}`}>
        <Pencil size={15} />
      </button>
      <button type="button" className={`${tool} hover:text-seed`} onClick={onDelete} aria-label={`Remove ${label}`}>
        <Trash2 size={15} />
      </button>
    </div>
  );
}

// ---- Forms -----------------------------------------------------------------------------------

function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <fieldset>
      <legend className="label">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={value === o.id}
            onClick={() => onChange(o.id)}
            className={`min-h-9 rounded-full border px-3 text-sm ${value === o.id ? 'border-accent bg-accent text-accent-ink' : 'border-line text-ink-2 hover:text-ink'}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

const WHO_OPTIONS: { id: ChecklistWho | ''; label: string }[] = [
  { id: '', label: 'No one in particular' },
  { id: 'you', label: WHO_LABEL.you },
  { id: 'claude', label: WHO_LABEL.claude },
];

function FormButtons({ saveLabel = 'Save' }: { saveLabel?: string }) {
  return (
    <div className="flex justify-end pt-2">
      <button type="submit" className="btn-primary">
        {saveLabel}
      </button>
    </div>
  );
}

function ChecklistForm({ checklist, onDone }: { checklist: Checklist; onDone: () => void }) {
  const [title, setTitle] = useState(checklist.title);
  const [note, setNote] = useState(checklist.note ?? '');
  return (
    <form
      className="space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        await updateChecklist(checklist.id, { title, note });
        onDone();
      }}
    >
      <Field label="Name" htmlFor="cl-title">
        <input id="cl-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} data-autofocus />
      </Field>
      <Field label="Note (optional)" htmlFor="cl-note">
        <input id="cl-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <FormButtons />
    </form>
  );
}

function SectionForm({ section, onSave }: { section?: ChecklistSection; onSave: (edit: SectionEdit) => Promise<void> }) {
  const [title, setTitle] = useState(section?.title ?? '');
  const [note, setNote] = useState(section?.note ?? '');
  const [who, setWho] = useState<ChecklistWho | ''>(section?.who ?? '');
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave({ title: title.trim() || 'New section', note, who });
      }}
    >
      <Field label="Name" htmlFor="sec-title">
        <input id="sec-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} data-autofocus />
      </Field>
      <Field label="One-line note (optional)" htmlFor="sec-note">
        <input id="sec-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Choice label="Who" value={who} options={WHO_OPTIONS} onChange={setWho} />
      <FormButtons saveLabel={section ? 'Save' : 'Add section'} />
    </form>
  );
}

const KIND_OPTIONS: { id: ChecklistItemKind; label: string }[] = [
  { id: 'task', label: 'One tick' },
  { id: 'chips', label: 'Numbers' },
  { id: 'heading', label: 'Subheading' },
];

function ItemForm({ item, onSave }: { item?: ChecklistItem; onSave: (edit: ItemEdit) => Promise<void> }) {
  const [kind, setKind] = useState<ChecklistItemKind>(item?.kind ?? 'task');
  const [title, setTitle] = useState(item?.title ?? '');
  const [note, setNote] = useState(item?.note ?? '');
  const [who, setWho] = useState<ChecklistWho | ''>(item?.who ?? '');
  const [chips, setChips] = useState(chipsText(item?.chips) || '6');
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void onSave({ kind, title, note, who, ...(kind === 'chips' ? { chips: parseChips(chips) } : {}) });
      }}
    >
      <Choice label="Kind" value={kind} options={KIND_OPTIONS} onChange={setKind} />
      <Field label={kind === 'heading' ? 'Subheading' : 'What to do'} htmlFor="item-title">
        <input id="item-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} data-autofocus required />
      </Field>
      {kind === 'chips' && (
        <Field label="Numbers" htmlFor="item-chips">
          <input id="item-chips" className="input" value={chips} onChange={(e) => setChips(e.target.value)} placeholder="6, or 1–12, 13–24, 25–36" />
          <p className="mt-1 text-xs text-muted">One number for that many (6 gives 1 to 6), or labels with commas between.</p>
        </Field>
      )}
      <Field label="One-line note (optional)" htmlFor="item-note">
        <input id="item-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {kind !== 'heading' && <Choice label="Who" value={who} options={WHO_OPTIONS} onChange={setWho} />}
      <FormButtons saveLabel={item ? 'Save' : 'Add item'} />
    </form>
  );
}
