'use strict';
// examples/tasks/pages/TasksPage.ts in plain JS (see index.js).
const { expect } = require('@playwright/test');
class TasksPage {
  constructor(page) {
    this.page = page;
    this.rows = page.locator('[data-testid="task-row"]');
    this.stats = page.locator('#stats');
    this.error = page.getByRole('alert');
    this.newTask = page.getByLabel('New task');
  }
  async open() { await this.page.goto('/app'); }
  async add(title) { await this.newTask.fill(title); await this.page.getByRole('button', { name: 'Add' }).click(); }
  async addAndConfirm(title) {
    await this.newTask.fill(title);
    await Promise.all([
      this.page.waitForResponse(r => r.url().includes('/api/tasks') && r.request().method() === 'POST' && r.ok(), { timeout: 10000 }),
      this.page.getByRole('button', { name: 'Add' }).click(),
    ]);
    await this.page.reload();
    await expect(this.rows.filter({ hasText: title })).toBeVisible();
  }
  async expectTaskTitle(i, title) { await expect(this.rows.nth(i).locator('.title')).toHaveText(title); }
}
module.exports = { TasksPage };
