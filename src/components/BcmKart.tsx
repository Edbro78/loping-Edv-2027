import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { publicUrl } from '../config';
import { KART_HTML_VER } from '../kartBuild';
import { useUi } from '../i18n/useUi';
import { applyRaceToFrame } from '../lib/raceMapFrame';
import type { RacePayload } from '../lib/raceMap';

/** Kameravisning i kartet: Oversikt, Følg løper eller Fri kamera. */
export type BcmKartModus = 'overview' | 'follow' | 'free';

/** Metoder du kan kalle via ref: `kartRef.current?.settModus('follow')`. */
export interface BcmKartHandle {
  pause: () => void;
  fortsett: () => void;
  settModus: (modus: BcmKartModus) => void;
}

export interface BcmKartProps {
  /** Er kartet synlig nå? Iframen opprettes første gang dette blir true, og kartet pauser når det blir false. */
  aktiv: boolean;
  /** URL til den ferdige kartfila. Standard: public/bcm/bergen-city-marathon-3d.html. */
  src?: string;
  /** Kameravisning ved oppstart. Standard: 'overview'. */
  startModus?: BcmKartModus;
  /** Kalles én gang når kartet er ferdig lastet. */
  onKlar?: () => void;
  /** Løpeplanen som infoboksen og flyturen skal vise. Null mens planen lastes. */
  race?: RacePayload | null;
  /** Tekst i boksen til planen er klar. */
  raceWaiting?: string;
  className?: string;
}

type TilKart = { type: 'bcm:pause' } | { type: 'bcm:resume' } | { type: 'bcm:mode'; mode: BcmKartModus };

const STANDARD_SRC = publicUrl(`bcm/bergen-city-marathon-3d.html?v=${KART_HTML_VER}`);

/** Mobilnettlesere (Safari, Vivaldi, Chrome på telefon). */
export function isPhoneLike(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    window.matchMedia('(max-width: 840px) and (pointer: coarse)').matches
  );
}

/**
 * Bergen City Marathon 3D-kart i en iframe.
 * Iframen holder kartets egen CSS/JS helt adskilt fra dashboardet.
 */
const BcmKart = forwardRef<BcmKartHandle, BcmKartProps>(function BcmKart(
  { aktiv, src = STANDARD_SRC, startModus = 'overview', onKlar, race = null, raceWaiting = '', className },
  ref,
) {
  const m = useUi();
  const phone = isPhoneLike();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [mobilKlar, setMobilKlar] = useState(!phone);
  const [opprettet, setOpprettet] = useState(aktiv && !phone);
  const [klar, setKlar] = useState(false);
  const onKlarRef = useRef(onKlar);
  onKlarRef.current = onKlar;

  useEffect(() => {
    if (aktiv && mobilKlar) {
      setOpprettet(true);
      return;
    }
    if (!aktiv && phone) {
      setOpprettet(false);
      setKlar(false);
      setMobilKlar(false);
    }
  }, [aktiv, mobilKlar, phone]);

  const send = useCallback((melding: TilKart) => {
    frameRef.current?.contentWindow?.postMessage(melding, window.location.origin === 'null' ? '*' : window.location.origin);
  }, []);

  useEffect(() => {
    const vedMelding = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      if ((e.data as { type?: string } | null)?.type === 'bcm:ready') {
        setKlar(true);
        onKlarRef.current?.();
      }
    };
    window.addEventListener('message', vedMelding);
    return () => window.removeEventListener('message', vedMelding);
  }, []);

  useEffect(() => {
    if (klar && startModus !== 'overview') send({ type: 'bcm:mode', mode: startModus });
  }, [klar, startModus, send]);

  useEffect(() => {
    if (klar) send({ type: aktiv ? 'bcm:resume' : 'bcm:pause' });
  }, [aktiv, klar, send]);

  useEffect(() => {
    const frame = frameRef.current;
    const win = frame?.contentWindow as { __api?: unknown } | null;
    if (!frame || !win?.__api) return;
    applyRaceToFrame(frame, race, raceWaiting);
  }, [klar, opprettet, race, raceWaiting]);

  useImperativeHandle(
    ref,
    () => ({
      pause: () => send({ type: 'bcm:pause' }),
      fortsett: () => send({ type: 'bcm:resume' }),
      settModus: (modus) => send({ type: 'bcm:mode', mode: modus }),
    }),
    [send],
  );

  const visMobilStart = aktiv && phone && !mobilKlar;

  return (
    <div className={['bcm-kart', className].filter(Boolean).join(' ')}>
      {visMobilStart && (
        <div className="bcm-kart__mobil-start">
          <p className="bcm-kart__mobil-start-title">{m.raceMap.mobileStartTitle}</p>
          <p className="bcm-kart__mobil-start-body">{m.raceMap.mobileStartBody}</p>
          <button type="button" className="btn primary bcm-kart__mobil-start-btn" onClick={() => setMobilKlar(true)}>
            {m.raceMap.mobileStartBtn}
          </button>
        </div>
      )}
      {opprettet && (
        <iframe
          ref={frameRef}
          className="bcm-kart__frame"
          src={src}
          title="Bergen City Marathon – 3D-kart over løypa"
          allow="fullscreen"
          allowFullScreen
        />
      )}
      {opprettet && !klar && <div className="bcm-kart__laster">Laster 3D-kart …</div>}
    </div>
  );
});

export default BcmKart;