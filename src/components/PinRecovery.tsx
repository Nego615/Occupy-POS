import { useMemo, useState, type FormEvent } from 'react';
import { Button } from './Button';
import { hasRole, rolesLabel, type StaffMember } from '../data/staff';
import { usePos } from '../lib/store';
import { supabase } from '../lib/supabase';
import { readShop } from '../lib/subscription';

type Stage = 'verify' | 'reset' | 'done';

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 4);

/**
 * Recovering a forgotten admin PIN without another admin to hand. The person
 * proves they hold the shop's own account — the same email and password used
 * to set up the register — then sets a new PIN for an owner or manager. The
 * account is the shop's root of trust, so holding it is enough to get back in.
 *
 * Only offered when the register runs against a shop account (Supabase). On a
 * browser-only shop there's no account to check against, so the lock screen
 * doesn't show the way in here.
 */
export function PinRecovery({ onClose }: { onClose: () => void }) {
  const { staff, setPin } = usePos();
  const [stage, setStage] = useState<Stage>('verify');

  // Owners and managers — the admins someone would be locked out of. Active
  // only, since a PIN signs in no one who isn't.
  const admins = useMemo(
    () => staff.filter((m) => m.active && (hasRole(m, 'owner') || hasRole(m, 'manager'))),
    [staff],
  );

  if (stage === 'reset') {
    return (
      <ResetStep
        admins={admins}
        setPin={setPin}
        onDone={() => setStage('done')}
        onCancel={onClose}
      />
    );
  }

  if (stage === 'done') {
    return (
      <div className="signin__actions">
        <h1 className="signin__title">PIN reset</h1>
        <p className="signin__sub">Sign in with the new PIN. You can change it again from Staff.</p>
        <Button size="lg" block onClick={onClose}>
          Back to sign in
        </Button>
      </div>
    );
  }

  return <VerifyStep onVerified={() => setStage('reset')} onCancel={onClose} />;
}

/** Step one: confirm the person holds this device's shop account. */
function VerifyStep({ onVerified, onCancel }: { onVerified: () => void; onCancel: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const client = supabase;
    if (!client) return setError('This register isn’t linked to a shop account.');
    setBusy(true);
    setError(null);

    // The account this device already uses. Matching the email to it first
    // keeps signing in from switching the device over to a different shop.
    const { data: sess } = await client.auth.getSession();
    const current = sess.session?.user;
    if (!current?.email) {
      setBusy(false);
      return setError('This device isn’t linked to a shop account, so there’s nothing to check against.');
    }
    if (email.trim().toLowerCase() !== current.email.toLowerCase()) {
      setBusy(false);
      return setError('That email isn’t this register’s shop account.');
    }

    const { data, error: signInError } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (signInError || !data.user) {
      setBusy(false);
      return setError('That password doesn’t match the shop account.');
    }

    // Confirm it's still a registered shop. `undefined` means we couldn't tell
    // (offline, or no platform) — the email and password already proved the
    // account, so only an outright "not a shop" is refused.
    const shop = await readShop(client, data.user.id);
    setBusy(false);
    if (shop === null) {
      return setError('That account isn’t registered as a shop.');
    }
    onVerified();
  }

  return (
    <form className="signin__fields" onSubmit={submit} noValidate>
      <h1 className="signin__title">Reset a forgotten PIN</h1>
      <p className="signin__sub">
        Confirm the shop account — the email and password you set this register up with.
      </p>
      <label className="signin__field">
        <span>Shop account email</span>
        <input
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoFocus
        />
      </label>
      <label className="signin__field">
        <span>Password</span>
        <input
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {error && (
        <p className="signin__error" role="alert">
          {error}
        </p>
      )}
      <div className="signin__actions">
        <Button type="submit" size="lg" block disabled={busy}>
          {busy ? 'Checking…' : 'Continue'}
        </Button>
        <button type="button" className="signin__not-me" onClick={onCancel}>
          Back to sign in
        </button>
      </div>
    </form>
  );
}

/** Step two: pick an admin and set their new PIN. */
function ResetStep({
  admins,
  setPin,
  onDone,
  onCancel,
}: {
  admins: StaffMember[];
  setPin: (id: string, pin: string) => string | null;
  onDone: () => void;
  onCancel: () => void;
}) {
  // Default to an owner if there is one, else the first admin.
  const [id, setId] = useState(() => (admins.find((m) => hasRole(m, 'owner')) ?? admins[0])?.id ?? '');
  const [pin, setPinValue] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!id) return setError('There’s no owner or manager to reset.');
    if (!/^\d{4}$/.test(pin)) return setError('The PIN must be exactly 4 digits.');
    if (pin !== confirm) return setError('The two PINs don’t match.');
    const problem = setPin(id, pin);
    if (problem) return setError(problem);
    onDone();
  }

  return (
    <form className="signin__fields" onSubmit={submit} noValidate>
      <h1 className="signin__title">Set a new PIN</h1>
      <p className="signin__sub">Choose who to reset, then pick their new 4-digit PIN.</p>

      <fieldset className="recover__who">
        <legend className="sr-only">Who to reset</legend>
        {admins.map((m) => (
          <label key={m.id} className={m.id === id ? 'recover__who-opt recover__who-opt--on' : 'recover__who-opt'}>
            <input
              type="radio"
              name="recover-who"
              value={m.id}
              checked={m.id === id}
              onChange={() => setId(m.id)}
            />
            <span className="recover__who-name">{m.name}</span>
            <span className="recover__who-role">{rolesLabel(m)}</span>
          </label>
        ))}
      </fieldset>

      <label className="signin__field">
        <span>New 4-digit PIN</span>
        <input
          className="mono"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          value={pin}
          onChange={(e) => {
            setPinValue(digits(e.target.value));
            setError(null);
          }}
          autoFocus
        />
      </label>
      <label className="signin__field">
        <span>Confirm PIN</span>
        <input
          className="mono"
          type="password"
          inputMode="numeric"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => {
            setConfirm(digits(e.target.value));
            setError(null);
          }}
        />
      </label>
      {error && (
        <p className="signin__error" role="alert">
          {error}
        </p>
      )}
      <div className="signin__actions">
        <Button type="submit" size="lg" block>
          Set PIN
        </Button>
        <button type="button" className="signin__not-me" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
