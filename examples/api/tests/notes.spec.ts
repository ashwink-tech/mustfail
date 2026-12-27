import { test as base, expect } from '@playwright/test';

type Note = { slug: string; text: string; tag: string };
// Makes a note, and deletes it afterwards by the slug the API gave it.
const test = base.extend<{ makeNote: (tag?: string) => Promise<Note> }>({
  makeNote: async ({ request }, use) => {
    const slugs: string[] = [];
    await use(async tag => {
      const note: Note = await (await request.post('/api/notes', { data: { text: 'Call the bank', tag } })).json();
      slugs.push(note.slug);
      return note;
    });
    for (const slug of slugs) await request.delete(`/api/notes/${slug}`, { failOnStatusCode: false });
  },
});

test('a deleted note leaves the list', async ({ request, makeNote }) => {
  const { slug } = await makeNote();
  expect((await request.delete(`/api/notes/${slug}`)).status()).toBe(204);
  const { notes } = await (await request.get('/api/notes')).json();
  expect(notes.map((n: Note) => n.slug)).not.toContain(slug);
});
test('a note cannot be changed without signing in', async ({ request, makeNote }) => {
  const { slug } = await makeNote();
  expect((await request.put(`/api/notes/${slug}`, { data: { text: 'Mine now' } })).status()).toBe(401);
  expect((await request.get(`/api/notes/${slug}`)).status()).toBe(200);
});
test('a new note has no comments', async ({ request, makeNote }) => {
  const { slug } = await makeNote();
  const { comments } = await (await request.get(`/api/notes/${slug}/comments`)).json();
  expect(comments.map((c: { id: number }) => c.id)).toEqual([]);
});
test('a tag shows up in the list of tags', async ({ request, makeNote }) => {
  const { tag } = await makeNote('errands');
  expect((await (await request.get('/api/tags')).json()).tags).toContain(tag);
});
// The delete comes after its only check: tidying up, not what the test is about.
test('creates a note, and tidies up itself', async ({ request }) => {
  const res = await request.post('/api/notes', { data: { text: 'Buy stamps' } });
  expect(res.status()).toBe(201);
  await request.delete(`/api/notes/${(await res.json()).slug}`);
});
