// US EPA AQI categories. Colors are a slightly muted take on the EPA hues;
// category is always also given as text, never by color alone.
// means: general public guidance in plain words, the same for everyone. brief: fits a narrow column.
export const CATS = [
  { lo: 0,   hi: 50,  key: 'good',      label: 'Good',                           short: 'Good',      hex: '#398764',
    brief: 'Good', means: 'The air is clean.' },
  { lo: 51,  hi: 100, key: 'moderate',  label: 'Moderate',                       short: 'Moderate',  hex: '#d19c18',
    brief: 'Moderate', means: 'Fine for most people.' },
  { lo: 101, hi: 150, key: 'usg',       label: 'Unhealthy for Sensitive Groups', short: 'USG',       hex: '#d6752b',
    brief: 'Sensitive', means: 'Hard on kids, older adults and anyone with heart or lung trouble.' },
  { lo: 151, hi: 200, key: 'unhealthy', label: 'Unhealthy',                      short: 'Unhealthy', hex: '#c74940',
    brief: 'Unhealthy', means: 'Bad for everyone. Cut back on time outside.' },
  { lo: 201, hi: 300, key: 'very',      label: 'Very Unhealthy',                 short: 'Very Unh.', hex: '#755488',
    brief: 'Very bad', means: 'Very bad for everyone. Stay inside if you can.' },
  { lo: 301, hi: 500, key: 'hazardous', label: 'Hazardous',                      short: 'Hazardous', hex: '#74263f',
    brief: 'Hazardous', means: 'Dangerous. Stay inside with the windows closed.' },
];

export function category(aqi) {
  if (aqi == null || !Number.isFinite(aqi)) return null;
  const v = Math.round(aqi);
  return CATS.find(c => v <= c.hi) || CATS[CATS.length - 1];
}

export const catHex = aqi => category(aqi)?.hex ?? '#8a8d90';

// Open-Meteo variable names. Concentrations are all µg/m³ in that API.
export const POLLUTANTS = [
  { key: 'pm2_5',            aqiKey: 'us_aqi_pm2_5',            label: 'PM2.5', name: 'Fine particles' },
  { key: 'ozone',            aqiKey: 'us_aqi_ozone',            label: 'O₃',    name: 'Ozone' },
  { key: 'pm10',             aqiKey: 'us_aqi_pm10',             label: 'PM10',  name: 'Coarse particles' },
  { key: 'nitrogen_dioxide', aqiKey: 'us_aqi_nitrogen_dioxide', label: 'NO₂',   name: 'Nitrogen dioxide' },
  { key: 'carbon_monoxide',  aqiKey: 'us_aqi_carbon_monoxide',  label: 'CO',    name: 'Carbon monoxide' },
  { key: 'sulphur_dioxide',  aqiKey: 'us_aqi_sulphur_dioxide',  label: 'SO₂',   name: 'Sulfur dioxide' },
];
