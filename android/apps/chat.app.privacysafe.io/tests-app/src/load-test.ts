/*
 Copyright (C) 2025 3NSoft Inc.

 This program is free software: you can redistribute it and/or modify it under
 the terms of the GNU General Public License as published by the Free Software
 Foundation, either version 3 of the License, or (at your option) any later
 version.

 This program is distributed in the hope that it will be useful, but
 WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 See the GNU General Public License for more details.

 You should have received a copy of the GNU General Public License along with
 this program. If not, see <http://www.gnu.org/licenses/>.
*/
import { createApp } from 'vue';
import TestApp from '@tests/test-app.vue';
import RoutedComponent from '@tests/test-routed-component.vue';
import { setupMainApp } from '@tests/app-setup';
import { createRouter, createWebHashHistory } from 'vue-router';
import { initializeServices } from '@main/common/services/external-services';
import { defer } from '@tests/lib-common/processes/deferred';
import { stringifyErr } from '@tests/lib-common/exceptions/error';
import { logErr } from './test-page-utils';
import { removeInboxLeftoversOfEarlierRuns } from '@tests/libs-for-tests/inbox-cleanup';

declare const w3n: web3n.testing.CommonW3N;

/**
 * Must match the template of the users in stress-test/test-setup.json.
 */
const STRESS_USER_PREFIX = 'test_user_';

/**
 * Must match the template of the users in stress-test/test-setup-probe.json.
 */
const PROBE_USER_PREFIX = 'probe_user_';

const { promise, reject, resolve } = defer<void>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(window as any).preTestProc = promise;

const routerForTestApp = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/test-route' },
    { path: '/index.html', redirect: '/test-route' },
    {
      path: '/test-route',
      name: 'test',
      component: RoutedComponent
    }
  ]
});

/**
 * Tells an ASMail load run (stress-test/) from the ordinary suite.
 *
 * The two stands differ in how their users are named: the load stand's are
 * `test_user_*`, while the ordinary suite's are `chat app ... tester ...`.
 * Reading this window's own id is enough, and it neither probes a user that
 * may not exist nor touches the ordinary flow.
 */
async function isAsmailStressRun(): Promise<boolean> {
  try {
    const { userId } = await w3n.testStand.staticTestInfo();
    return (typeof userId === 'string') && userId.startsWith(STRESS_USER_PREFIX);
  } catch {
    return false;
  }
}

/**
 * Tells a run of the ASMail server probe (stress-test/asmail-server-probe.ts),
 * the same way a stress run is told: by the name of this window's test user.
 */
async function isAsmailServerProbeRun(): Promise<boolean> {
  try {
    const { userId } = await w3n.testStand.staticTestInfo();
    return (typeof userId === 'string') && userId.startsWith(PROBE_USER_PREFIX);
  } catch {
    return false;
  }
}

function startTestSuite(): void {
  // The inbox first: see removeInboxLeftoversOfEarlierRuns for why, and why it
  // has to happen before initializeServices() starts the background component.
  removeInboxLeftoversOfEarlierRuns()
  .then(() => initializeServices())
  .then(() => {
    const app = createApp(TestApp, { reject, resolve });
    setupMainApp(app, routerForTestApp);
    app.mount(`#test-app-vue`);
  })
  .catch(err => {
    // The reason goes into the message itself: the stand's log serializes the
    // error argument with JSON.stringify, and an RPC exception comes out of that
    // as `{}` - which is exactly what the run of 2026-08-14 printed instead of
    // naming the service that timed out.
    logErr(`Failed to initialize test app: ${stringifyErr(err)}`, err);
    reject(err);
  });
}

async function start(): Promise<void> {
  if (await isAsmailStressRun()) {
    // preTestProc is deliberately left pending: boot1.js waits on it before it
    // starts jasmine, so no spec runs in a load window, and the load module is
    // what ends the run (see its orchestrator).
    const { userNum } = await w3n.testStand.staticTestInfo();
    const { runAsmailStress } = await import('../../stress-test/asmail-stress');
    await runAsmailStress(userNum);
    return;
  }
  if (await isAsmailServerProbeRun()) {
    // as in a stress run, preTestProc stays pending, and the probe ends the run
    const { userNum } = await w3n.testStand.staticTestInfo();
    const { runAsmailServerProbe } = await import('../../stress-test/asmail-server-probe');
    await runAsmailServerProbe(userNum);
    return;
  }
  startTestSuite();
}

start().catch(err => {
  logErr(`Failed to start the test app: ${stringifyErr(err)}`, err);
  reject(err);
});
