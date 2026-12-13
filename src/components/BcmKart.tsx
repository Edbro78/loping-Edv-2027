import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { publicUrl } from '../config';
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

const STANDARD_SRC = publicUrl('bcm/bergen-city-marathon-3d.html');

/** iOS (WebKit) krasjer om WebGL-iframes lever videre i bakgrunnen («gjentagende problem»). */
function isIosWebKit(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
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
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [opprettet, setOpprettet] = useState(aktiv); // lazy-load: iframen lages først når kartet vises
  const [klar, setKlar] = useState(false);
  const onKlarRef = useRef(onKlar);
  onKlarRef.current = onKlar;
  const unloadOffscreen = isIosWebKit();

  useEffect(() => {
    if (aktiv) {
      setOpprettet(true);
      return;
    }
    // På iOS: fjern iframe når fanen forlates, så WebGL-minnet frigjøres.
    if (unloadOffscreen) {
      setOpprettet(false);
      setKlar(false);
    }
  }, [aktiv, unloadOffscreen]);

  const send = useCallback((melding: TilKart) => {
    // Samme origin som dashboardet: send bare til den
    frameRef.current?.contentWindow?.postMessage(melding, window.location.origin === 'null' ? '*' : window.location.origin);
  }, []);

  // Kartet sier fra med 'bcm:ready' når det er ferdig lastet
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

  // Startvisning når kartet er klart
  useEffect(() => {
    if (klar && startModus !== 'overview') send({ type: 'bcm:mode', mode: startModus });
  }, [klar, startModus, send]);

  // Pause når skjult, fortsett når synlig (sparer CPU/GPU)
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

  return (
    <div className={['bcm-kart', className].filter(Boolean).join(' ')}>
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
      {!klar && <div className="bcm-kart__laster">Laster 3D-kart …</div>}
    </div>
  );
});

export default BcmKart;
