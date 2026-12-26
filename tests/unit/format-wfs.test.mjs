// Formatet «wfs-points»: punktdekning med stasjoner som punkter, posisjon og tid per rad, NaN som manglende. Oppdiktede stasjoner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWfsPoints, KEEP_S } from '../../src/formats/wfs.js';
import { FORMATS } from '../../src/formats/index.js';

const at = 1784116800;
const pt = (id, name, lat, lon) => `<gml:pointMember><gml:Point gml:id="point-${id}" srsName="x" srsDimension="2">
  <gml:name>${name}</gml:name>
  <gml:pos>${lat} ${lon} </gml:pos></gml:Point></gml:pointMember>`;
const doc = (rows) => `<?xml version="1.0" encoding="UTF-8"?><wfs:FeatureCollection timeStamp="x">
${pt(900001, 'Testfjellet &amp; Co', '69.10000', '20.90000')}${pt(900002, 'Testbygda', '68.50000', '23.50000')}
<swe:field name="t2m"/><swe:field name="ws_10min"/><swe:field name="wg_10min"/><swe:field name="wd_10min"/><swe:field name="snow_aws"/>
<gmlcov:positions>
${rows.map((r) => `${r[0]} ${r[1]}  ${r[2]}`).join('\n')}
</gmlcov:positions>
<gml:doubleOrNilReasonTupleList>
${rows.map((r) => r[3]).join(' \n')}
</gml:doubleOrNilReasonTupleList></wfs:FeatureCollection>`;

test('formatet i registeret: mange stasjoner og hele rader', () => {
  assert.deepEqual([FORMATS['wfs-points'].multi, FORMATS['wfs-points'].wholeRows], [true, true]);
});

test('svaret: radene kobles til stasjonen via posisjonen, NaN er manglende, og bare de siste timene brukes', () => {
  const rows = parseWfsPoints(doc([
    ['69.10000', '20.90000', at - KEEP_S - 600, '-5.0 3.0 6.0 200.0 NaN'],
    ['69.10000', '20.90000', at, '-6.1 4.2 7.7 210.0 45.0'],
    ['68.50000', '23.50000', at, 'NaN NaN NaN NaN -1.0'],
    ['68.50000', '23.50000', at - 600, '-2.0 NaN NaN NaN NaN'],
  ]));
  assert.deepEqual(rows.map((o) => ({ ...o })), [
    { ref: '900002', time: at - 600, temp_c: -2 },
    { ref: '900001', time: at, temp_c: -6.1, wind_ms: 4.2, gust_ms: 7.7, dir_deg: 210, snow_cm: 45 },
  ]);
  assert.deepEqual(rows.stations.map((s) => [s.ref, s.name, s.lat]), [['900001', 'Testfjellet & Co', 69.1], ['900002', 'Testbygda', 68.5]]);
  assert.throws(() => parseWfsPoints('<ExceptionReport/>'), /feil fra kilden/);
  assert.throws(() => parseWfsPoints('{}'), /ukjent filformat/);
});
