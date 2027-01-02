// Startretningene fra Flylogg til stasjonene som står på en start (src/takeoffsectors.js), med oppdiktede steder
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stationSectors } from '../../src/takeoffsectors.js';

const launch = { id: 'sted-a', name: 'Testfjellet', lat: 68.5, lon: 16.5, elevation_m: 540, sectors: [{ from: 290, to: 20, quality: 'good' }, { from: 20, to: 45, quality: 'marginal', ekstra: 1 }] };

test('stasjonene på starten får startretningene, også de andre målerne på samme sted', () => {
  const st = [
    { id: 'a', lat: 68.5005, lon: 16.5005, masl: 530, place: 'p1' },
    { id: 'b', lat: 68.5005, lon: 16.5005, masl: 530, place: 'p1' },
    { id: 'vei', lat: 68.5001, lon: 16.5001, masl: 520, kind: 'road' },
    { id: 'dal', lat: 68.5002, lon: 16.5002, masl: 100 },
    { id: 'langt', lat: 68.6, lon: 16.5, masl: 540 },
  ];
  const m = stationSectors(st, [launch]);
  assert.deepEqual([...m.keys()].sort(), ['a', 'b']);
  assert.deepEqual(JSON.parse(m.get('a')), [{ from: 290, to: 20, quality: 'good' }, { from: 20, to: 45, quality: 'marginal' }]);
});

test('uten sektorer eller uten stasjon på starten blir det ingenting', () => {
  assert.equal(stationSectors([{ id: 'a', lat: 68.5, lon: 16.5 }], [{ ...launch, sectors: [] }]).size, 0);
  assert.equal(stationSectors([{ id: 'a', lat: 60, lon: 10 }], [launch]).size, 0);
  assert.equal(stationSectors([], null).size, 0);
});
