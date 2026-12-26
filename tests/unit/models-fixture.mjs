// Oppdiktede værmodeller og adresser til testene for varselmodulen (fc/src/models.js). Aldri ekte modeller eller kilder.
import { setModels } from '../../fc/src/models.js';

export const TEST_MODELS = [
  { id: 'modell-a', api: 'modell_a', label: 'Modell A', thermal: true },
  { id: 'modell-b', api: 'modell_b', label: 'Modell B', thermal: true },
  { id: 'modell-c', api: 'modell_c', label: 'Modell C', thermal: true },
  { id: 'modell-d', api: 'modell_d', label: 'Modell D', thermal: true },
  { id: 'modell-e', api: 'modell_e', label: 'Modell E' },
];
export const TEST_API = {
  runs_url: 'https://runs.example.invalid/v1/forecast',
  forecast_url: 'https://forecast.example.invalid/v1/forecast',
  past_url: 'https://past.example.invalid/v1/forecast',
  credit: 'Kilde A', credit_url: 'https://example.invalid/', thermal_default: 'modell-a',
};
export const useTestModels = () => setModels(TEST_MODELS, TEST_API);
useTestModels();
