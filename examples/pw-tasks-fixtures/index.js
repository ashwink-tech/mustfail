'use strict';
// The tasks example's tests/fixtures.ts as a plain-JS package. test/e2e.js copies it into the generated
// tasks-pkg example's node_modules (a real folder, as a registry install leaves it), so the specs get `test`
// from a package. Keep it in step with examples/tasks: tasks-pkg's grades must equal tasks'.
const { test: base, expect } = require('@playwright/test');
const { TasksPage } = require('./TasksPage');
const test = base.extend({
  tasksPage: async ({ page, request, baseURL }, use, testInfo) => {
    const ws = 'w' + testInfo.parallelIndex;
    await page.context().addCookies([{ name: 'ws', value: ws, url: baseURL }]);
    await request.get('/__reset', { headers: { cookie: 'ws=' + ws } });
    const p = new TasksPage(page); await p.open(); await use(p);
  },
});
module.exports = { test, expect, TasksPage };
