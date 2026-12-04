# Bergen City Marathon – 3D-kart (fane i dashboard)

Interaktivt 3D-kart med flytur over løypa til Bergen City Marathon.
Kartet er **én selvstendig HTML-fil** som fungerer offline. Den trenger ingen server-API, ingen nøkler og laster ingenting fra nettet.

## Innhold

```
bcm-3d-kart/
├── README.md
├── react/                                  ← KOPIER INNHOLDET HIT INN I PROSJEKTROTA DI
│   ├── public/bcm/bergen-city-marathon-3d.html   ferdig kart (ca. 11 MB, alt innebygd)
│   └── src/
│       ├── components/BcmKart.tsx          iframe-komponenten (lazy-load, pause, ref-API)
│       ├── components/BcmKartLag.tsx       holder kartet i live i layouten på tvers av ruter
│       ├── pages/KartSide.tsx              tom side for ruten /kart
│       └── styles/bcm-kart.css             stilene (egen fil, rører ikke global.css)
├── dist/bergen-city-marathon-3d.html       samme kartfil (for andre bruksområder)
└── src/                                    kildekode og data for å bygge kartet på nytt
```

Mappene i `react/` har samme struktur som prosjektet ditt (`public/`, `src/components/`, `src/pages/`, `src/styles/`). Ingen eksisterende filer blir overskrevet.

---

## Legge kartet inn som fane (React 18 + TypeScript + Vite + react-router-dom)

### Steg 1: Kopier filene
Kopier innholdet i `react/` inn i prosjektrota, slik at du får:
```
public/bcm/bergen-city-marathon-3d.html
src/components/BcmKart.tsx
src/components/BcmKartLag.tsx
src/pages/KartSide.tsx
src/styles/bcm-kart.css
```
Kartfila ligger i `public/`, så Vite serverer den som den er (`/bcm/bergen-city-marathon-3d.html`) og bundler den ikke. Ingen nye npm-pakker trengs.

### Steg 2: Ta med stilene
Legg til én linje øverst i `src/styles/global.css`:
```css
@import './bcm-kart.css';
```
(`@import` må stå før alle andre regler i fila. Alternativt: `import './styles/bcm-kart.css';` i `main.tsx`.)

Juster `--bcm-kart-hoyde` i `bcm-kart.css` slik at den passer høyden på toppmenyen og fanene dine (standard: `calc(100vh - 64px)`).

### Steg 3: Legg kartlaget i layouten
I layout-komponenten som har `<Outlet />` (den som tegner menyen og fanene), legger du `<BcmKartLag />` rett etter `<Outlet />`:
```tsx
import { Outlet } from 'react-router-dom';
import BcmKartLag from '../components/BcmKartLag';

export default function DashboardLayout() {
  return (
    <>
      {/* … din eksisterende meny / faner … */}
      <main>
        <Outlet />
        <BcmKartLag sti="/kart" />
      </main>
    </>
  );
}
```
**Hvorfor i layouten og ikke på siden?** Med react-router avmonteres en side når man går til en annen rute. Hvis kartet lå på siden, måtte det bygges på nytt (20–60 s) hver gang fanen åpnes. I layouten lastes kartet én gang. Deretter skjules og pauses det når en annen fane er valgt, og vises umiddelbart når du går tilbake.

### Steg 4: Legg til ruten og fanen
Ruten må finnes, men siden er tom fordi kartet tegnes av laget i layouten.

Med `<Routes>`:
```tsx
import KartSide from './pages/KartSide';

<Route path="/" element={<DashboardLayout />}>
  {/* … dine eksisterende ruter … */}
  <Route path="kart" element={<KartSide />} />
</Route>
```
Med `createBrowserRouter`:
```tsx
{ path: 'kart', element: <KartSide /> },   // i children til layout-ruten
```
Fanen i menyen: `<NavLink to="/kart">3D-kart</NavLink>`.

Bruker du en annen sti enn `/kart`, setter du samme sti i `<BcmKartLag sti="/din-sti" />`.

### Steg 5: Test
```bash
npm run dev
```
Åpne `/kart`. Første gang vises «Laster 3D-kart …» i 20–60 sekunder mens 3D-modellen bygges, deretter kommer kartet. Gå til en annen fane og tilbake: kartet skal komme fram med en gang, akkurat der du forlot det.

### Hva komponentene gjør (testet)
Jeg testet dette i et Vite + React 18 + TypeScript (strict) + react-router-dom 6-prosjekt:
1. På andre ruter enn `/kart` lastes kartet ikke i det hele tatt (lazy-load).
2. På `/kart` lastes kartet, og «laster»-teksten forsvinner når kartet melder at det er klart.
3. På en annen rute er kartet skjult og helt pauset (bruker ikke CPU/GPU).
4. Tilbake på `/kart` er det samme kart-instans (ikke lastet på nytt), og det fortsetter der det var.

### Valgfritt: styre kartet fra dashboardet
```tsx
import { useRef } from 'react';
import BcmKartLag from '../components/BcmKartLag';
import type { BcmKartHandle } from '../components/BcmKart';

const kartRef = useRef<BcmKartHandle>(null);
<BcmKartLag ref={kartRef} sti="/kart" startModus="overview" onKlar={() => console.log('kart klart')} />

kartRef.current?.settModus('follow');   // 'overview' | 'follow' | 'free'
kartRef.current?.pause();
kartRef.current?.fortsett();
```

### Enklere variant (uten å holde kartet i live)
Vil du heller ha kartet bare på siden, kan `KartSide.tsx` være:
```tsx
import BcmKart from '../components/BcmKart';
export default function KartSide() {
  return <div className="bcm-kart-lag"><BcmKart aktiv /></div>;
}
```
Da trengs ikke `BcmKartLag` i layouten, men kartet bygges på nytt hver gang fanen åpnes.

---

## Meldinger mellom dashboard og kart (postMessage)
Dette håndteres av `BcmKart.tsx`. Oversikten er med til informasjon.

| Retning | Melding | Virkning |
|---|---|---|
| dashboard → kart | `{ type: 'bcm:pause' }` | stopper rendringen |
| dashboard → kart | `{ type: 'bcm:resume' }` | starter igjen og tilpasser størrelsen |
| dashboard → kart | `{ type: 'bcm:mode', mode: 'overview' \| 'follow' \| 'free' }` | bytter kameravisning |
| kart → dashboard | `{ type: 'bcm:ready' }` | kartet er ferdig lastet |

Kartet pauser også av seg selv når hele nettleserfanen er skjult.

## Krav og tips
- **Nettleser:** moderne Chrome, Edge, Firefox eller Safari med WebGL 2. Kvalitetsknappene i kartet (Ultra/Høy/Rask) kan brukes på svakere maskiner.
- **Content-Security-Policy:** hvis dashboardet har CSP, må den tillate iframe fra egen origin (`frame-src 'self'`). Kartfila har innebygde skript, så serveren må ikke sette en streng `script-src`-CSP-header på selve kartfila.
- **Deploy:** kartfila havner i byggets `dist/bcm/` via `public/`. Serveren bør komprimere `.html` med gzip/brotli (11 MB → ca. 3 MB). Har appen en annen `base` i `vite.config.ts`, følger stien med automatisk (`import.meta.env.BASE_URL`).
- **Ytelse:** én WebGL-kontekst. Første lasting tar 20–60 s, avhengig av maskin.
- **Opphavsrett:** kartdata © OpenStreetMap-bidragsytere (ODbL) via OpenMapTiles/OpenFreeMap, terreng fra Mapzen/AWS Terrain Tiles. Kildehenvisningen vises nederst i kartet og må stå der. 3D-motoren bruker three.js (MIT) og n8ao (MIT).

---

## Bygge kartet på nytt (bare hvis du vil endre noe)

Skriptene bruker faste stier under `/tmp/claude-0/`. Det enkleste er å peke den stien til `src`-mappa med en symbolsk lenke. Det ferdige resultatet havner da i `dist/`. Kopier den deretter til `public/bcm/` i dashboardet.

### Krav
- Node.js 18+
- Python 3.10+ med `numpy scipy shapely networkx pillow` (og `mapbox-vector-tile` hvis du vil hente kartdata på nytt)

### Steg
1. Gå til pakkemappa og lag lenken:
   ```bash
   cd bcm-3d-kart
   ```
   ```bash
   ln -sfn "$PWD/src" /tmp/claude-0
   ```
2. Installer JavaScript-avhengighetene:
   ```bash
   cd src/app && npm install && cd ../..
   ```
3. **Bare endret 3D-motoren** (`src/app/main.js` eller `template.html`):
   ```bash
   bash src/scripts/assemble.sh
   ```
4. **Endret løypa** (skriptene i `src/scripts`): kjør hele løypekjeden, deretter bygg data og HTML:
   ```bash
   bash src/scripts/pipeline.sh
   ```
   ```bash
   cd src/scripts && python3 build_data.py && cd ../..
   ```
   ```bash
   bash src/scripts/assemble.sh
   ```
5. **Ny GPX-fil:** gjør den om til løypedata først, og kjør deretter steg 4:
   ```bash
   python3 src/scripts/gpx2json.py src/gpx/BCM-2025.gpx
   ```

### Hva skriptene gjør
| Skript | Oppgave |
|---|---|
| `gpx2json.py` | GPX → `data/gpx_raw.json` |
| `gpx_route.py` | rydder GPX-sporet og gir hvert punkt et gatenavn |
| `carsnap.py` | legger løypa i bilveien der den skal gå i veien |
| `reroute.py` | brukerens rettelser: tvungne bilvei-strekk, fortau i Møllendalsveien, langs sjøen ved Nonnestien, containerhavna, broen ved AdO, ingen kryssing av bygg |
| `fixstep.py`, `fixturn.py`, `fixcar.py` | glatter overgangen ved Møllendal, snur før Nygårdstangen viadukt, låser 1,13–2,16 km til bilveien |
| `build_data.py` | lager `data/scene.json` (bygg, terreng, veier, trær, løype) |
| `assemble.sh` | bundler `main.js` og lager `dist/bergen-city-marathon-3d.html` |
| `zoom.py`, `shot.js` | kontrollplott av løypa og skjermbilder (verktøy) |
| `dl.py`, `dl2.py`, `decode.py` | henter og dekoder kartfliser og terreng på nytt (trenger nett) |

Viktige plasseringer i `main.js`: drikkestasjoner (`STATION_PLACES`, `stationIndices`), grus/stein ved Store Lungegårdsvann (`SHORE_POLY_LL`), Fløibanen (`buildFloibanen`), containerhavna (`buildContainerPort`).
