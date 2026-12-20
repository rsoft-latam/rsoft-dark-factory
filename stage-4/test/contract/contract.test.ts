// Black-box contract suite of the Exposure service, stage 4.
//
//   BASE_URL=http://localhost:8080 node --test test/contract/contract.test.ts
//
// It resets the service again and again: never point it at state you want to keep.
// All sections run one after another in this one process, because they share one service.
import { describe } from 'node:test';
import { BASE_URL } from './client.ts';
import daysAndVersions from './s03-days-and-versions.ts';
import runtimeContract from './s04-runtime-contract.ts';
import callers from './s05-callers.ts';
import releasesAndAdvisories from './s06-s07-releases-and-advisories.ts';
import deploymentsAndScans from './s08-deployments-and-scans.ts';
import exposures from './s09-exposures.ts';
import plansAndRisk from './s10-s11-plans-and-risk.ts';
import retries from './s12-retries.ts';
import stateTransfer from './s13-state-transfer.ts';
import ecosystems from './stage-2-ecosystems.ts';
import upgradeAndDashboard from './stage-2-upgrade-and-dashboard.ts';
import yanksAndFreezes from './stage-2-yanks-and-freezes.ts';
import requirements from './stage-3-requirements.ts';
import thePast from './stage-3-the-past.ts';
import advisoriesOverTime from './stage-4-advisories.ts';
import lateScansAndKnown from './stage-4-late-scans.ts';
import acceptances from './stage-4-acceptances.ts';
import quarters from './quarters.ts';

const skip = BASE_URL === '' ? 'set BASE_URL to run the contract suite' : false;

describe('contract', { skip, concurrency: 1 }, () => {
  describe('§3 days and versions', daysAndVersions);
  describe('§4 runtime contract', runtimeContract);
  describe('§5 callers', callers);
  describe('§6 and §7 releases and advisories', releasesAndAdvisories);
  describe('§8 deployments and scans', deploymentsAndScans);
  describe('§9 exposures', exposures);
  describe('§10 and §11 plans and risk', plansAndRisk);
  describe('§12 retries', retries);
  describe('§13 state transfer', stateTransfer);
  describe('stage 2: ecosystems and versions', ecosystems);
  describe('stage 2: slots, yanks and freezes', yanksAndFreezes);
  describe('stage 2: state of stage 1, and the dashboard', upgradeAndDashboard);
  describe('stage 3: requirements, via and sets of upgrades', requirements);
  describe('stage 3: reading the past, and state of stage 2', thePast);
  describe('stage 4: amendments, withdrawals and exploits found late', advisoriesOverTime);
  describe('stage 4: late scans, what was known, and state of stage 3', lateScansAndKnown);
  describe('stage 4: accepted risk', acceptances);
  describe('whole quarters against a reference model', quarters);
});
