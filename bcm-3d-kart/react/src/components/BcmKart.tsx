import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';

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
  /** URL til den ferdige kartfila. Standard: `<base>/bcm/bergen-city-marathon-3d.html` (fila legges i `public/bcm/`). */
  src?: string;
  /** Kameravisning ved oppstart. Standard: 'overview'. */
  startModus?: BcmKartModus;
  /** Kalles én gang når kartet er ferdig lastet. */
  onKlar?: () => void;
  className?: string;
}

type TilKart = { type: 'bcm:pause' } | { type: 'bcm:resume' } | { type: 'bcm:mode'; mode: BcmKartModus };

const STANDARD_SRC = `${import.meta.env.BASE_URL}bcm/bergen-city-marathon-3d.html`;

/**
 * Bergen City Marathon 3D-kart i en iframe.
 * Iframen holder kartets egen CSS/JS helt adskilt fra dashboardet.
 */
const BcmKart = forwardRef<BcmKartHandle, BcmKartProps>(function BcmKart(
  { aktiv, src = STANDARD_SRC, startModus = 'overview', onKlar, className },
  ref,
) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [opprettet, setOpprettet] = useState(aktiv); // lazy-load: iframen lages først når kartet vises
  const [klar, setKlar] = useState(false);
  const onKlarRef = useRef(onKlar);
  onKlarRef.current = onKlar;

  useEffect(() => {
    if (aktiv) setOpprettet(true);
  }, [aktiv]);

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
