import en from './en';
import fr from './fr';
import type { TranslationDictionary } from './en';

export type Pluralization = {
  readonly zero: string;
  readonly one: string;
  readonly other: string;
};

export type TranslationKey<T, P extends string = ''> = T extends Pluralization
  ? P
  : T extends string
    ? P
    : T extends readonly unknown[]
      ? never
      : T extends object
        ? {
            [K in keyof T & string]: T[K] extends Pluralization
              ? P extends ''
                ? K
                : `${P}.${K}`
              : T[K] extends string
                ? P extends ''
                  ? K
                  : `${P}.${K}`
                : TranslationKey<T[K], P extends '' ? K : `${P}.${K}`>;
          }[keyof T & string]
        : never;

export type Key = TranslationKey<TranslationDictionary>;

export const translations = { en, fr };
