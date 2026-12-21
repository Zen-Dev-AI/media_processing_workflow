import { describe, expect, it } from 'vitest';
import { DatabaseConfigError, resolveDatabaseUrl } from './database-url.js';

const fields = {
  DATABASE_HOST: 'db.example.internal',
  DATABASE_PORT: '5432',
  DATABASE_NAME: 'app_db',
  DATABASE_USER: 'app',
  DATABASE_PASSWORD: 'secret',
};

describe('resolveDatabaseUrl', () => {
  it('returns undefined when nothing is set', () => {
    expect(resolveDatabaseUrl({})).toBeUndefined();
  });

  it('treats blank values as unset', () => {
    expect(
      resolveDatabaseUrl({ DATABASE_URL: '', DATABASE_HOST: '' }),
    ).toBeUndefined();
  });

  it('uses DATABASE_URL as given', () => {
    const url = 'postgresql://postgres:postgres@localhost:5433/app_db';
    expect(resolveDatabaseUrl({ DATABASE_URL: url })).toBe(url);
  });

  it('prefers DATABASE_URL over the fields', () => {
    const url = 'postgresql://a:b@localhost:5433/app_db';
    expect(resolveDatabaseUrl({ ...fields, DATABASE_URL: url })).toBe(url);
  });

  it('builds the URL from the fields', () => {
    expect(resolveDatabaseUrl(fields)).toBe(
      'postgresql://app:secret@db.example.internal:5432/app_db',
    );
  });

  it('encodes special characters in the credentials', () => {
    const url = resolveDatabaseUrl({
      ...fields,
      DATABASE_USER: 'app@x',
      DATABASE_PASSWORD: 'p@ss:w/rd#?%',
    })!;
    const parsed = new URL(url);
    expect(decodeURIComponent(parsed.username)).toBe('app@x');
    expect(decodeURIComponent(parsed.password)).toBe('p@ss:w/rd#?%');
    expect(parsed.hostname).toBe('db.example.internal');
    expect(parsed.pathname).toBe('/app_db');
  });

  it('rejects a partial set of fields, naming what is missing', () => {
    const { DATABASE_PASSWORD: _, ...partial } = fields;
    expect(() => resolveDatabaseUrl(partial)).toThrow(DatabaseConfigError);
    expect(() => resolveDatabaseUrl(partial)).toThrow(/DATABASE_PASSWORD/);
  });

  it('rejects a port that is not a number', () => {
    expect(() =>
      resolveDatabaseUrl({ ...fields, DATABASE_PORT: 'abc' }),
    ).toThrow(/port number/);
  });

  it('adds sslmode=require to the built URL', () => {
    expect(resolveDatabaseUrl({ ...fields, DATABASE_SSL: 'require' })).toBe(
      'postgresql://app:secret@db.example.internal:5432/app_db?sslmode=require',
    );
  });

  it('adds sslmode=require to a given URL, keeping its other parameters', () => {
    const url = resolveDatabaseUrl({
      DATABASE_URL: 'postgresql://a:b@host:5432/db?application_name=api',
      DATABASE_SSL: 'require',
    })!;
    expect(new URL(url).searchParams.get('sslmode')).toBe('require');
    expect(new URL(url).searchParams.get('application_name')).toBe('api');
  });

  it('rejects any other DATABASE_SSL value', () => {
    expect(() =>
      resolveDatabaseUrl({ ...fields, DATABASE_SSL: 'true' }),
    ).toThrow(DatabaseConfigError);
  });
});
