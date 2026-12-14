import { useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { AdSlot } from '../components/AdSlot';
import { ElevationProfile } from '../components/ElevationProfile';
import { LazyCourseMap } from '../components/LazyCourseMap';
import { MileAid, MilePractical, MileWeather } from '../components/MilePage';
import { ArticleView } from '../i18n/ArticleView';
import { articles } from '../i18n/articles';
import { useUi } from '../i18n/useUi';
import { useActivePlan } from '../state/active';
import { usePreviewLocale } from '../state/previewLocale';

const SECTIONS = [
  { id: 'loypeguide', key: 'loypeguide' as const },
  { id: 'hoydeprofil', key: 'hoydeprofil' as const },
  { id: 'drikkestasjoner', key: 'drikkestasjoner' as const },
  { id: 'tempoplan', key: 'tempoplan' as const },
  { id: 'tempostrategi', key: 'tempostrategi' as const },
  { id: 'praktisk', key: 'praktisk' as const },
  { id: 'trening', key: 'trening' as const },
  { id: 'om', key: 'om' as const },
];

function useHashScroll() {
  const { hash } = useLocation();
  useEffect(() => {
    if (!hash) return;
    const id = decodeURIComponent(hash.slice(1));
    const run = () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const t = window.setTimeout(run, 60);
    return () => window.clearTimeout(t);
  }, [hash]);
}

function GuideIntro() {
  const m = useUi();
  const hi = m.homeIntro;
  const bl = hi.linkBlurbs;
  const p4 = hi.paragraphs[3]!;
  const p4Parts = p4.split('bergencitymarathon.no');
  return (
    <article className="about wrap about--nested">
      <div className="about-in">
        <h3>{hi.h2s[0]}</h3>
        <p>{hi.paragraphs[0]}</p>
        <p>{hi.paragraphs[1]}</p>
        <p>{hi.paragraphs[2]}</p>
        <p>
          {p4Parts[0]}
          <a href="https://www.bergencitymarathon.no" target="_blank" rel="noopener">
            bergencitymarathon.no
          </a>
          {p4Parts[1] ?? ''}
        </p>
        <h3>{hi.h2s[1]}</h3>
        <ul className="home-links" style={{ color: 'inherit' }}>
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>{m.nav[s.key]}</a> – {bl[s.key]}
            </li>
          ))}
        </ul>
        <p className="pull">{hi.pull}</p>
        <p>{hi.closing}</p>
        <AdSlot slot="0000000001" />
      </div>
    </article>
  );
}

/** Samleside for løypeguide, høyde, drikkestasjoner, tempo, praktisk og trening. */
export function InformasjonPage() {
  const { locale } = usePreviewLocale();
  const m = useUi();
  const { plan } = useActivePlan();
  const h = m.hoydeprofil;
  useHashScroll();

  return (
    <div className="informasjon">
      <header className="wrap informasjon-head">
        <p className="kicker ink">BCM 2027</p>
        <h1>{m.nav.informasjon}</h1>
        <nav className="informasjon-toc" aria-label={m.nav.informasjon}>
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`}>
              {m.nav[s.key]}
            </a>
          ))}
        </nav>
      </header>

      <section id="loypeguide" className="informasjon-section">
        <ArticleView doc={articles.loypeguide[locale]} nested />
        <GuideIntro />
      </section>

      <section id="hoydeprofil" className="informasjon-section">
        <article className="about wrap about--nested">
          <div className="about-in">
            <p className="kicker ink">{h.kicker}</p>
            <h2 className="informasjon-section-title">{h.h1}</h2>
            <p className="lead">{h.intro}</p>
          </div>
        </article>
        <div className="wrap panels hoydeprofil-panels informasjon-panels">
          <ElevationProfile />
        </div>
        <LazyCourseMap />
        <article className="about wrap about--nested about-after-panels">
          <div className="about-in">
            <p className="help">{h.help}</p>
            <AdSlot slot="0000000002" />
          </div>
        </article>
      </section>

      <section id="drikkestasjoner" className="informasjon-section">
        <div className="wrap">
          <h2 className="informasjon-section-title informasjon-section-title--solo">{m.nav.drikkestasjoner}</h2>
        </div>
        {plan ? (
          <div className="wrap panels mile informasjon-mile">
            <MileAid />
            <MileWeather />
            <MilePractical />
          </div>
        ) : (
          <div className="wrap">
            <p className="intro">{m.common.loading}</p>
          </div>
        )}
      </section>

      <section id="tempoplan" className="informasjon-section">
        <ArticleView doc={articles.tempoplan[locale]} nested />
      </section>

      <section id="tempostrategi" className="informasjon-section">
        <ArticleView doc={articles.tempostrategi[locale]} nested />
      </section>

      <section id="praktisk" className="informasjon-section">
        <ArticleView doc={articles.praktisk[locale]} nested />
      </section>

      <section id="trening" className="informasjon-section">
        <ArticleView doc={articles.trening[locale]} nested />
      </section>

      <section id="om" className="informasjon-section">
        <ArticleView doc={articles.om[locale]} nested />
      </section>

      <p className="wrap informasjon-foot">
        <Link to="/bcm-lope-guide">{m.nav.home}</Link>
      </p>
    </div>
  );
}
