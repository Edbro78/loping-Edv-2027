import { AdSlot } from '../components/AdSlot';
import { HomeToolLink } from '../components/HomeToolLink';
import type { ArticleDoc } from './types';

type Props = {
  doc: ArticleDoc;
  /** Når artikkelen ligger inne i en samleside: h1→h2, h2→h3. */
  nested?: boolean;
};

export function ArticleView({ doc, nested = false }: Props) {
  const Title = nested ? 'h2' : 'h1';
  return (
    <article className={`about wrap${nested ? ' about--nested' : ''}`}>
      <div className="about-in">
        <p className="kicker ink">{doc.kicker}</p>
        <Title className={nested ? 'informasjon-section-title' : undefined}>{doc.h1}</Title>
        <p className="lead">{doc.lead}</p>
        {doc.homeToolLink && <HomeToolLink to={doc.homeToolTo}>{doc.homeToolLink}</HomeToolLink>}
        {doc.blocks.map((block, i) => {
          if (block.type === 'h2') {
            const Sub = nested ? 'h3' : 'h2';
            return <Sub key={i}>{block.text}</Sub>;
          }
          if (block.type === 'pull') return <p className="pull" key={i}>{block.text}</p>;
          if (block.type === 'help') return <p className="help" key={i}>{block.text}</p>;
          return <p key={i}>{block.text}</p>;
        })}
        {doc.adSlots?.map((slot) => (
          <AdSlot key={slot} slot={slot} />
        ))}
      </div>
    </article>
  );
}
