/*
 Copyright (C) 2024 - 2026 3NSoft Inc.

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
import { createPinia } from 'pinia';
import { dialogs, notifications, storeNotifications, theme, vueBus } from '@v1nt1248/3nclient-lib/plugins';

import '@v1nt1248/3nclient-lib/variables.css';
import '@v1nt1248/3nclient-lib/style.css';
import '@/common/assets/styles/main.css';

import i18n from '@/common/data/i18';
import { piniaRouter } from '@/common/plugins/pinia-router';
import { router } from './router';

import App from '@/mobile/pages/app/app.vue';
import { initLogging, makeLogger } from '@/common/utils/logger';

const log = makeLogger('MobileMain');

function initialApp() {
  initLogging();
  try {
    const pinia = createPinia();
    pinia.use(piniaRouter);
    pinia.use(storeNotifications);

    const app = createApp(App);
    app.config.globalProperties.$router = router;

    app.use(pinia).use(i18n).use(vueBus).use(notifications).use(dialogs).use(theme, { theme: 'dark' }).use(router);
    app.mount('#mobile');
  } catch (err) {
    log.error('Creating the app failed', err);
  }
}

initialApp();
