/* The owner's side of the AI connector: create a private link for ChatGPT or
 * Claude, see what is connected, and cut it off.
 *
 * The link is the credential and the server shows it ONCE, so this screen has to
 * make three things impossible to miss: copy it now, treat it like a password,
 * and what exactly it lets an outside company read. */

import { useState } from 'react';
import { Check, Copy, Link2, Trash2 } from 'lucide-react';

import { useConfirm } from '@/components/ConfirmDialog';
import { ErrorState } from '@/components/ErrorState';
import { LoadingState } from '@/components/LoadingState';
import { Modal } from '@/components/Modal';
import {
  can,
  useCreateMcpConnection,
  useMcpConnections,
  useMe,
  useRevokeMcpConnection,
  type McpConnection,
  type McpScope,
} from '@/lib/api';
import { fmtDay } from '@/lib/dates';
import { toast } from '@/lib/toast';

const SCOPE_LABEL: Record<McpScope, string> = {
  read_sales: 'Sales, menu and nightly findings',
  read_inventory: 'Stock levels',
  read_finance: 'Cash, bank and online balances',
  write_followup: 'Mark a finding as something to deal with',
};

const OPTIONAL: { scope: McpScope; hint: string }[] = [
  { scope: 'read_inventory', hint: 'What is in stock and what is running low.' },
  { scope: 'read_finance', hint: "Your money position. Leave this off unless you want it to answer questions about it." },
  { scope: 'write_followup', hint: 'The one thing it can change. It can never take a payment, edit a price or touch an order.' },
];

export function McpConnectionsPanel() {
  const me = useMe();
  const list = useMcpConnections();
  const revoke = useRevokeMcpConnection();
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const canManage = can(me.data, 'mcp:manage');

  const onRevoke = async (c: McpConnection) => {
    const yes = await confirm({
      title: `Disconnect ${c.label}?`,
      message: 'It loses access straight away. To use it again you would create a new link.',
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!yes) return;
    revoke
      .mutateAsync(c.id)
      .then(() => toast.success('Disconnected', c.label))
      .catch((e: { message?: string }) => toast.error('Could not disconnect', e.message));
  };

  return (
    <div className="tab-section" style={{ maxWidth: '100%' }}>
      <h2>AI assistant</h2>
      <p className="tab-sub">
        Let your own ChatGPT or Claude answer questions about this cafe. It reads only what you
        allow, and what it reads is sent to the company that runs that assistant.
      </p>

      {list.isPending && <LoadingState />}
      {list.isError && !list.data && <ErrorState onRetry={() => list.refetch()} />}

      {list.data && (
        <ul className="mcp-list">
          {list.data.length === 0 && <li className="mcp-empty">Nothing is connected.</li>}
          {list.data.map((c) => (
            <li key={c.id} className="mcp-row">
              <div className="mcp-row__main">
                <strong>{c.label}</strong>
                <span>{c.scopes.map((s) => SCOPE_LABEL[s] ?? s).join(' · ')}</span>
                <span>
                  {c.last_used_at ? `Last used ${fmtDay(c.last_used_at)}` : 'Never used'}
                  {c.expires_at ? ` · stops working ${fmtDay(c.expires_at)}` : ''} · sees what{' '}
                  {c.actor} can see
                </span>
              </div>
              {canManage && (
                <button
                  type="button"
                  className="btn danger"
                  onClick={() => void onRevoke(c)}
                  disabled={revoke.isPending}
                >
                  <Trash2 size={14} strokeWidth={1.5} /> Disconnect
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canManage && (
        <button type="button" className="btn primary" onClick={() => setCreating(true)}>
          <Link2 size={14} strokeWidth={1.5} /> Connect an assistant
        </button>
      )}

      {creating && <CreateConnection onClose={() => setCreating(false)} />}
    </div>
  );
}

function CreateConnection({ onClose }: { onClose: () => void }) {
  const create = useCreateMcpConnection();
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState<McpScope[]>([]);
  const [copied, setCopied] = useState(false);
  // Held here only: closing the dialog is the last anyone sees of it.
  const url = create.data?.url;

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      toast.error('Could not copy', 'Select the link and copy it by hand.');
    }
  };

  if (url) {
    return (
      <Modal open title="Copy your link now" subtitle="It is not shown again." onClose={onClose}>
        <input
          readOnly
          value={url}
          aria-label="Connector link"
          onFocus={(e) => e.currentTarget.select()}
        />
        <button type="button" className="btn primary" style={{ marginTop: 12 }} onClick={() => void copy()}>
          {copied ? <Check size={14} strokeWidth={1.8} /> : <Copy size={14} strokeWidth={1.5} />}
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <ol className="mcp-steps">
          <li>In ChatGPT or Claude, open its settings and add a custom connector.</li>
          <li>Paste this link as the address. If it asks about sign-in, choose none.</li>
          <li>Ask it something, like “how did yesterday go?”</li>
        </ol>
        <div className="banner-warn">
          Treat this link like a password: anyone who has it can read what you allowed. If it gets
          out, disconnect it here.
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal open title="Connect an assistant" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create
            .mutateAsync({ label: label.trim(), scopes })
            .catch((err: { message?: string }) => toast.error('Could not connect', err.message));
        }}
      >
        <label htmlFor="mcp-label">Name</label>
        <input
          id="mcp-label"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="My ChatGPT"
          maxLength={60}
          required
        />
        <div className="field-hint">So you can tell connections apart later.</div>

        <fieldset className="mcp-scopes">
          <legend>What it may see</legend>
          <label className="mcp-scope">
            <input type="checkbox" checked disabled />
            <span>
              {SCOPE_LABEL.read_sales}
              <small>Always included.</small>
            </span>
          </label>
          {OPTIONAL.map(({ scope, hint }) => (
            <label key={scope} className="mcp-scope">
              <input
                type="checkbox"
                checked={scopes.includes(scope)}
                onChange={(e) =>
                  setScopes((s) => (e.target.checked ? [...s, scope] : s.filter((x) => x !== scope)))
                }
              />
              <span>
                {SCOPE_LABEL[scope]}
                <small>{hint}</small>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={create.isPending || !label.trim()}>
            {create.isPending ? 'Creating…' : 'Create link'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
