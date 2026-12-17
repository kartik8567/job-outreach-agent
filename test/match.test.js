import test from 'node:test';
import assert from 'node:assert/strict';
import { matchJob } from '../src/pipeline/match.js';
import { config } from '../src/config.js';

const st = config.defaults;

test('role, seniority and location filter for fresher backend roles', () => {
  assert.equal(matchJob({ title: 'Software Engineer, Backend (Node.js)', location: 'Bengaluru, India' }, st).ok, true);
  assert.equal(matchJob({ title: 'Backend Developer', location: 'Gurgaon' }, st).ok, true);
  assert.equal(matchJob({ title: 'SDE 1', location: 'Noida, Uttar Pradesh' }, st).ok, true);
  assert.equal(matchJob({ title: 'Senior Backend Engineer', location: 'Bengaluru' }, st).ok, false);
  assert.equal(matchJob({ title: 'Account Executive, Enterprise', location: 'Bengaluru' }, st).ok, false);
  assert.equal(matchJob({ title: 'Senior Designer (Brand and Marketing)', location: 'Bengaluru' }, st).ok, false);
  assert.equal(matchJob({ title: 'Backend Engineer', location: 'Pune, India' }, st).ok, false);
  assert.equal(matchJob({ title: 'Backend Engineer', location: 'Remote - US' }, st).ok, false);
  assert.equal(matchJob({ title: 'Backend Engineer', location: 'Remote, India' }, st).ok, true);
  assert.equal(matchJob({ title: 'Backend Engineer', location: 'Bengaluru', description: 'You have 4+ years of experience' }, st).ok, false);
});

test('a bare "India" location is kept but labelled so the city gets checked', () => {
  const r = matchJob({ title: 'Software Engineer, Backend (Node.js)', location: 'India' }, st);
  assert.equal(r.ok, true);
  assert.match(r.reason, /city not stated/);
  assert.equal(matchJob({ title: 'Backend Engineer', location: 'Hyderabad, India' }, st).ok, false);
  assert.equal(matchJob({ title: 'Backend Engineer', location: 'Hyderabad', country: 'IN' }, st).ok, false);
});
