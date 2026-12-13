import { publicUrl } from '../config';

/** Solklokke over Vågen / Bryggen – egen HTML-side i iframe. */
export function NyForsidePage() {
  return (
    <iframe
      className="solklokke-frame"
      title="Vågen · Bryggen – solklokke"
      src={publicUrl('bergen-solklokke.html')}
    />
  );
}
