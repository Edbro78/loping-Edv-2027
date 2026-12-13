import { Link } from 'react-router-dom';
import { publicUrl } from '../config';
import { useUi } from '../i18n/useUi';

/** Solklokke over Vågen / Bryggen med inngang til løpeguiden. */
export function NyForsidePage() {
  const m = useUi();
  // Cache-bust: ellers kan nettleseren sitte på en gammel solklokke uten autoplay/loop.
  const solSrc = `${publicUrl('bergen-solklokke.html')}?v=portrait2`;
  return (
    <div className="ny-forside">
      <iframe
        className="solklokke-frame"
        title="Vågen · Bryggen – solklokke"
        src={solSrc}
        allow="autoplay"
      />
      <div className="ny-forside-cta">
        <h1 className="ny-forside-cta__title">{m.nyForside.title}</h1>
        <Link className="btn primary ny-forside-cta__btn" to="/bcm-lope-guide">
          {m.nyForside.start}
        </Link>
      </div>
    </div>
  );
}
