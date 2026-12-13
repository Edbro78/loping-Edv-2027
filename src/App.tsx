import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { PreviewLocaleProvider } from './state/previewLocale';
import { PlanProvider } from './state/plan';
import { CourseProvider } from './state/course';
import { HoverProvider } from './state/active';
import { SiteLayout } from './components/SiteLayout';
import { NotFoundPage } from './components/NotFoundPage';
import { HomePage } from './pages/HomePage';
import { NyForsidePage } from './pages/NyForsidePage';
import { InformasjonPage } from './pages/InformasjonPage';
import { OmPage } from './pages/OmPage';
import { VinnerePage } from './pages/VinnerePage';
import KartSide from './pages/KartSide';
import { KontaktPage } from './pages/KontaktPage';
import { PersonvernPage } from './pages/PersonvernPage';

export function App() {
  const { pathname, search, hash } = useLocation();
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return <Navigate to={`${pathname.replace(/\/+$/, '')}${search}${hash}`} replace />;
  }
  return (
    <PreviewLocaleProvider>
    <PlanProvider>
      <CourseProvider>
        <HoverProvider>
          <Routes>
            <Route element={<SiteLayout />}>
              <Route index element={<NyForsidePage />} />
              <Route path="ny-forside" element={<Navigate to="/" replace />} />
              <Route path="bcm-lope-guide" element={<HomePage />} />
              <Route path="informasjon" element={<InformasjonPage />} />
              <Route path="loypeguide" element={<Navigate to="/informasjon#loypeguide" replace />} />
              <Route path="hoydeprofil" element={<Navigate to="/informasjon#hoydeprofil" replace />} />
              <Route
                path="drikkestasjoner"
                element={<Navigate to="/informasjon#drikkestasjoner" replace />}
              />
              <Route path="tempoplan" element={<Navigate to="/informasjon#tempoplan" replace />} />
              <Route
                path="tempostrategi"
                element={<Navigate to="/informasjon#tempostrategi" replace />}
              />
              <Route path="praktisk" element={<Navigate to="/informasjon#praktisk" replace />} />
              <Route path="trening" element={<Navigate to="/informasjon#trening" replace />} />
              <Route path="om" element={<OmPage />} />
              <Route path="slik-lop-de-beste" element={<VinnerePage />} />
              <Route path="kart" element={<KartSide />} />
              <Route path="kontakt" element={<KontaktPage />} />
              <Route path="personvern" element={<PersonvernPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </HoverProvider>
      </CourseProvider>
    </PlanProvider>
    </PreviewLocaleProvider>
  );
}
