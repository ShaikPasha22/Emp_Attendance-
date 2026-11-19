import { MapPin, MapPinOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { GeoError } from '../lib/geo';
import { Button } from './ui/Button';
import { Banner } from './ui/Display';
import { Dialog } from './ui/Dialog';

interface Props {
  open: boolean;
  /** Current browser permission; 'denied' (or a DENIED error) switches to the unblock instructions. */
  permission: PermissionState | 'unknown';
  blocked: boolean;
  /** Takes a location reading, which makes the browser show its own Allow / Block popup. */
  onEnable: () => Promise<unknown>;
  onClose: () => void;
}

/**
 * Asks the employee to turn on location before clocking in. Browsers only let a page trigger their
 * permission popup, not open settings, so once location is blocked we explain how to unblock it.
 */
export function LocationPrompt({ open, permission, blocked, onEnable, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const denied = permission === 'denied' || blocked;

  // Granted from the browser popup or from site settings while this is open.
  useEffect(() => {
    if (open && permission === 'granted') onClose();
  }, [open, permission, onClose]);

  useEffect(() => {
    if (open) setError(null);
  }, [open]);

  const enable = async () => {
    setBusy(true);
    setError(null);
    try {
      await onEnable();
      onClose();
    } catch (err) {
      // DENIED flips the dialog to the instructions; other errors (location services off, timeout) show here.
      if (!(err instanceof GeoError && err.code === 'DENIED')) setError(err instanceof Error ? err.message : 'Could not get your location.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={denied ? 'Location is blocked' : 'Turn on location'}
      description={denied ? 'Allow location for this site to clock in.' : 'Your attendance is recorded with your location.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Not now
          </Button>
          <Button onClick={enable} loading={busy} icon={<MapPin className="size-4" />} data-autofocus>
            {denied ? 'Check again' : 'Enable location'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm text-slate-600">
        <div className="flex justify-center py-2">
          <span className={denied ? 'rounded-full bg-red-50 p-4 text-red-600' : 'rounded-full bg-brand-50 p-4 text-brand-600'}>
            {denied ? <MapPinOff className="size-8" /> : <MapPin className="size-8" />}
          </span>
        </div>
        {denied ? (
          <ol className="list-decimal space-y-2 pl-5">
            <li>Click the icon to the left of the web address (a lock or sliders icon).</li>
            <li>
              Set <span className="font-medium text-slate-900">Location</span> to <span className="font-medium text-slate-900">Allow</span>. If you don’t see it,
              open <span className="font-medium text-slate-900">Site settings</span>.
            </li>
            <li>On a phone, also make sure location (GPS) is switched on for your device.</li>
            <li>
              Come back and tap <span className="font-medium text-slate-900">Check again</span>. You may need to reload the page.
            </li>
          </ol>
        ) : (
          <p>
            Tap <span className="font-medium text-slate-900">Enable location</span>, then choose <span className="font-medium text-slate-900">Allow</span> when your
            browser asks.
          </p>
        )}
        {error && <Banner tone="error">{error}</Banner>}
      </div>
    </Dialog>
  );
}
