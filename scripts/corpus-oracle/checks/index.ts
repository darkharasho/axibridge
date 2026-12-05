/**
 * The check registry. One entry per named comparison; the runner iterates
 * this array and knows nothing else about what is compared.
 *
 * Adding a migration unit's checks: write `checks/<unit>.ts` exporting a
 * `Check[]` (see ../types.ts; rows carry anonymous keys only) and spread it
 * in below. Nothing else changes.
 */
import type { Check } from '../types';
import { rosterEncounterChecks } from './rosterEncounter';
import { damageChecks } from './damage';
import { boonsConditionsChecks } from './boonsConditions';
import { defenseSupportChecks } from './defenseSupport';
import { unit7Checks } from './unit7';
import { unit8aChecks } from './unit8a';
import { unit8bChecks } from './unit8b';
import { unit8cChecks } from './unit8c';
import { unit9Checks } from './unit9';
import { unit10Checks } from './unit10';
import { unit11aChecks } from './unit11a';
import { unit11bChecks } from './unit11b';
import { unit11cChecks } from './unit11c';
import { unit11dChecks } from './unit11d';
import { stepNChecks } from './stepN';
import { fu18Checks } from './fu18';

export const CHECKS: Check[] = [
    ...rosterEncounterChecks,
    ...damageChecks,
    ...boonsConditionsChecks,
    ...defenseSupportChecks,
    ...unit7Checks,
    ...unit8aChecks,
    ...unit8bChecks,
    ...unit8cChecks,
    ...unit9Checks,
    ...unit10Checks,
    ...unit11aChecks,
    ...unit11bChecks,
    ...unit11cChecks,
    ...unit11dChecks,
    ...stepNChecks,
    ...fu18Checks,
];
