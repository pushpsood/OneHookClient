import { hydrateRoot } from 'react-dom/client';
import { Introduction } from './Introduction';

hydrateRoot(
  document.getElementById('root')!,
  <Introduction pricing={location.pathname.split('/')[1] === 'pricing'} />
);
