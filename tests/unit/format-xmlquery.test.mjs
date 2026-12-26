// Formatet «xml-query»: POST med XML, nøkkelen bare i kroppen, og objekttypen fra adressen.
// Oppdiktede målepunkter, posisjoner, objekttype og nøkler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseXmlQuery, xmlQueryRequest } from '../../src/formats/xmlquery.js';
import { FORMATS } from '../../src/formats/index.js';

const at = Date.UTC(2026, 6, 15, 12, 20) / 1000;
const sample = new Date((at - 300) * 1000).toISOString();
const XML_URL = 'https://kilde.example.invalid/v2/data.json?type=TestPoint&lat=60.5&lon=15.5&km=40';
const xmlDoc = (points) => JSON.stringify({ RESPONSE: { RESULT: [{ TestPoint: points, INFO: { LASTMODIFIED: 'x' } }] } });
const xmlPoint = (id, extra = {}) => ({
  Id: id, Name: `Testveien ${id}`, Geometry: { WGS84: 'POINT (15.51 60.52)' },
  Observation: { Sample: sample, Air: { Temperature: { Value: -3.4 }, Dewpoint: { Value: -5.1 }, RelativeHumidity: { Value: 88 } },
    Wind: [{ Speed: { Value: 4.2 }, Direction: { Value: 270 } }],
    Aggregated10minutes: { Wind: { SpeedAverage: { Value: 4.0 }, SpeedMax: { Value: 7.9 } }, Precipitation: { TotalWaterEquivalent: { Value: 0.2 } } } },
  ...extra,
});

test('forespørselen: objekttypen og området fra adressen, nøkkelen escapet i kroppen og ikke i adressen', () => {
  const { endpoint, body } = xmlQueryRequest(XML_URL, 'nøkkel"<&>');
  assert.equal(endpoint, 'https://kilde.example.invalid/v2/data.json');
  assert.match(body, /authenticationkey="nøkkel&quot;&lt;&amp;&gt;"/);
  assert.match(body, /objecttype="TestPoint" schemaversion="2\.1"/);
  assert.match(body, /value="15\.5 60\.5" radius="40000m"/);
  assert.throws(() => xmlQueryRequest('https://kilde.example.invalid/v2/data.json?type=TestPoint&lat=x&lon=1', 'k'), /ugyldig område/);
  assert.throws(() => xmlQueryRequest('https://kilde.example.invalid/v2/data.json?all=1', 'k'), /ugyldig type/);
  assert.throws(() => xmlQueryRequest('https://kilde.example.invalid/v2/data.json?all=1&type=a"b', 'k'), /ugyldig type/);
  // Alle målepunktene: uten områdefilter
  const whole = xmlQueryRequest('https://kilde.example.invalid/v2/data.json?type=TestPoint&all=1', 'k').body;
  assert.doesNotMatch(whole, /WITHIN|FILTER/);
  assert.match(whole, /limit="2000"/);
});

test('formatet i registeret: POST med XML og JSON tilbake, mange stasjoner og hele rader', () => {
  const f = FORMATS['xml-query'];
  assert.deepEqual([f.multi, f.wholeRows], [true, true]);
  const r = f.request(XML_URL, 'k');
  assert.equal(r.endpoint, 'https://kilde.example.invalid/v2/data.json');
  assert.equal(r.contentType, 'text/xml; charset=utf-8');
  assert.equal(r.accept, 'application/json');
  assert.match(r.body, /<REQUEST>/);
});

test('svaret: felt fra 10-minuttersverdiene, og stasjonene med posisjon', () => {
  const rows = parseXmlQuery(xmlDoc([xmlPoint('TST1'), xmlPoint('TST2', { Observation: { Sample: sample } }), xmlPoint('TST3', { Deleted: true })]));
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { ref: 'TST1', time: at - 300, temp_c: -3.4, dewpoint_c: -5.1, rh_pct: 88, wind_ms: 4, gust_ms: 7.9, dir_deg: 270, precip_mm: 0.2 });
  assert.deepEqual(rows.stations.map((s) => s.ref), ['TST1', 'TST2']);
  assert.throws(() => parseXmlQuery(JSON.stringify({ RESPONSE: { RESULT: [{ ERROR: { MESSAGE: 'x' } }] } })), /feil fra kilden/);
  assert.throws(() => parseXmlQuery('<html>'), /ikke JSON/);
  assert.deepEqual([...parseXmlQuery(JSON.stringify({ RESPONSE: { RESULT: [{}] } }))], []);
});
