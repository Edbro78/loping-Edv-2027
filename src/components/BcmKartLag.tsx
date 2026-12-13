import { forwardRef, useMemo } from 'react';
import { useMatch } from 'react-router-dom';
import { buildRacePayload } from '../lib/raceMap';
import { useUi } from '../i18n/useUi';
import { useActivePlan } from '../state/active';
import { usePlan } from '../state/plan';
import BcmKart, { type BcmKartHandle, type BcmKartProps, isPhoneLike } from './BcmKart';

export interface BcmKartLagProps extends Omit<BcmKartProps, 'aktiv'> {
  /** Ruten der kartfanen vises. Standard: '/kart'. Underruter (f.eks. /kart/noe) teller også. */
  sti?: string;
}

/**
 * Holder kartet i live i layouten, slik at det ikke bygges på nytt hver gang brukeren
 * går til kartfanen. Legg det ved siden av <Outlet /> i dashboard-layouten.
 *
 * - På `sti`: kartet vises der sideinnholdet ellers står.
 * - På andre ruter: kartet er skjult og pauset, men beholdes i minnet.
 */
const BcmKartLag = forwardRef<BcmKartHandle, BcmKartLagProps>(function BcmKartLag({ sti = '/kart', ...rest }, ref) {
  const aktiv = useMatch({ path: sti, end: false }) !== null;
  const { plan } = useActivePlan();
  const { state } = usePlan();
  const ui = useUi();
  const phone = isPhoneLike();
  const race = useMemo(
    () => (plan && !phone ? buildRacePayload(plan, state.drink, ui) : null),
    [plan, state.drink, state.stopOn, ui, phone],
  );
  if (!aktiv && phone) return null;
  return (
    <div className={aktiv ? 'bcm-kart-lag' : 'bcm-kart-lag bcm-kart-lag--skjult'} aria-hidden={!aktiv}>
      <BcmKart ref={ref} aktiv={aktiv} race={race} raceWaiting={ui.raceMap.waiting} {...rest} />
    </div>
  );
});

export default BcmKartLag;
