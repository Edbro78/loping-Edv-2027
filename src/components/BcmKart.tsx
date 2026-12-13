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
  aktiv: boolean;
  src?: string;
  startModus?: BcmKartModus;
  onKlar?: () => void;
  race?: RacePayload | null;
  raceWaiting?: string;
  className?: string;
}

type TilKart = { type: 'bcm:pause' } | { type: 'bcm:resume' } | { type: 'bcm:mode'; mode: BcmKartModus };

export function kartPageUrl(): string {
  return publicUrl(`bcm/bergen-city-marathon-3d.html?v=${KART_HTML_VER}`);
}

/** Mobilnettlesere (Safari, Chrome, Vivaldi på telefon/nettbrett). */
export function isPhoneLike(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    window.matchMedia('(max-width: 840px) and (pointer: coarse)').matches
  );
}

/**
 * Desktop: 3D-kart i iframe. Mobil: egen fullskjerms-side (iframe + React krasjer Chrome/Safari).
 */
const BcmKart = forwardRef<BcmKartHandle, BcmKartProps>(function BcmKart(
  { aktiv, src = kartPageUrl(), startModus = 'overview', onKlar, race = null, raceWaiting = '', className },
  ref,
) {
  const m = useUi();
  const phone = isPhoneLike();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [opprettet, setOpprettet] = useState(aktiv && !phone);
  const [klar, setKlar] = useState(false);
  const [feil, setFeil] = useState('');
  const onKlarRef = useRef(onKlar);
  onKlarRef.current = onKlar;

  useEffect(() => {
    if (phone) return;
    if (aktiv) setOpprettet(true);
    else {
      setOpprettet(false);
      setKlar(false);
      setFeil('');
    }
  }, [aktiv, phone]);

  const send = useCallback((melding: TilKart) => {
    frameRef.current?.contentWindow?.postMessage(melding, window.location.origin === 'null' ? '*' : window.location.origin);
  }, []);

  useEffect(() => {
    const vedMelding = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return;
      const type = (e.data as { type?: string } | null)?.type;
      if (type === 'bcm:ready') {
        setKlar(true);
        setFeil('');
        onKlarRef.current?.();
      }
      if (type === 'bcm:error') {
        setFeil((e.data as { message?: string }).message || m.raceMap.loadFailed);
      }
    };
    window.addEventListener('message', vedMelding);
    return () => window.removeEventListener('message', vedMelding);
  }, [m.raceMap.loadFailed]);

  useEffect(() => {
    if (klar && startModus !== 'overview') send({ type: 'bcm:mode', mode: startModus });
  }, [klar, startModus, send]);

  useEffect(() => {
    if (klar) send({ type: aktiv ? 'bcm:resume' : 'bcm:pause' });
  }, [aktiv, klar, send]);

  useEffect(() => {
    if (phone) return;
    const frame = frameRef.current;
    const win = frame?.contentWindow as { __api?: unknown } | null;
    if (!frame || !win?.__api) return;
    applyRaceToFrame(frame, race, raceWaiting);
  }, [klar, opprettet, race, raceWaiting, phone]);

  useImperativeHandle(
    ref,
    () => ({
      pause: () => send({ type: 'bcm:pause' }),
      fortsett: () => send({ type: 'bcm:resume' }),
      settModus: (modus) => send({ type: 'bcm:mode', mode: modus }),
    }),
    [send],
  );

  if (phone && aktiv) {
    return (
      <div className={['bcm-kart', 'bcm-kart--mobil-ekstern', className].filter(Boolean).join(' ')}>
        <p className="bcm-kart__mobil-start-title">{m.raceMap.mobileStartTitle}</p>
        <p className="bcm-kart__mobil-start-body">{m.raceMap.mobileExternalBody}</p>
        <a className="btn primary bcm-kart__mobil-start-btn" href={src}>
          {m.raceMap.mobileOpenFullscreen}
        </a>
        <p className="bcm-kart__mobil-start-hint">{m.raceMap.mobileOpenHint}</p>
      </div>
    );
  }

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
      {opprettet && !klar && !feil && <div className="bcm-kart__laster">Laster 3D-kart …</div>}
      {feil && (
        <div className="bcm-kart__feil">
          <p>{feil}</p>
          <a className="btn primary" href={src} target="_blank" rel="noopener noreferrer">
            {m.raceMap.mobileOpenFullscreen}
          </a>
        </div>
      )}
    </div>
  );
});

export default BcmKart;