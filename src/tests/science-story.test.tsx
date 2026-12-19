// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { ScienceBestFit, useBestFitExample } from '../components/science/ScienceBestFit';
import { ScienceEvidence } from '../components/science/ScienceEvidence';

afterEach(() => {
  cleanup();
});

function WalkthroughDemo() {
  const example = useBestFitExample();
  return (
    <MemoryRouter>
      <ScienceBestFit example={example} />
    </MemoryRouter>
  );
}

it('updates the introduction and explains why a qualifying like can disappear', () => {
  const { container } = render(<WalkthroughDemo />);
  const photos = () =>
    Array.from(container.querySelectorAll('img'), (img) => img.getAttribute('src'));
  const [owner, isha] = photos();
  expect(owner).toBe('/media/profile-demo/profile-male-1.jpg');
  expect(isha).toBe('/media/profile-demo/profile-1.jpg');
  expect(screen.queryByText('Sample conversation')).toBeNull();
  const result = screen.getByRole('status');
  expect(result.textContent).toContain('Isha');
  fireEvent.click(screen.getByRole('button', { name: 'Language' }));
  expect(result.textContent).toContain('Tara');
  expect(photos()[0]).toBe(owner);
  expect(photos()[1]).toBeTruthy();
  expect([owner, isha]).not.toContain(photos()[1]);
  fireEvent.click(screen.getByText(/See all four likes/));
  const likes = screen.getByRole('list');
  expect(within(likes).getAllByRole('listitem')[0].textContent).toContain('Tara');
  expect(likes.textContent).toContain('Her distance limit is 4 km');
  expect(likes.textContent).toContain('introduction window has ended');

  const marriage = screen.getByRole('checkbox', { name: /Require marriage/ });
  fireEvent.click(marriage);
  expect(result.textContent).toContain('Isha');
  expect(likes.textContent).toContain('She chose partnership');
  const distance = screen.getByRole('slider', { name: /distance limit/ });
  fireEvent.change(distance, { target: { value: '3' } });
  expect(result.textContent).toContain('No eligible likes');
  expect(photos()).toEqual([owner]);
  expect(screen.queryByRole('button', { name: /Like .* back/ })).toBeNull();
  fireEvent.click(marriage);
  expect(result.textContent).toContain('Tara');
});

it.each([
  ['Isha', /chai vs coffee/],
  ['Tara', /Hindi poetry/],
] as const)('shows one chat with %s only after an explicit like back', (name, firstLine) => {
  render(<WalkthroughDemo />);
  screen.getByRole('group', { name: /fictional likes/ }).scrollIntoView = vi.fn();
  if (name === 'Tara') fireEvent.click(screen.getByRole('button', { name: 'Language' }));
  expect(screen.queryByRole('list', { name: 'Fictional messages' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Like ' + name + ' back' }));
  expect(screen.getByRole('status').textContent).toContain('Aarav and ' + name + ' can chat.');
  expect(screen.getByRole('list', { name: 'Fictional messages' }).textContent).toMatch(firstLine);
  expect(screen.queryByRole('button', { name: /Like .* back/ })).toBeNull();
  expect(screen.getByRole('link', { name: 'Get OneHook' }).getAttribute('href')).toBe('/#get-app');
  fireEvent.click(screen.getByRole('button', { name: 'Replay demo' }));
  expect(screen.getByRole('status').textContent).toContain('Isha appears first');
  expect(screen.queryByRole('list', { name: 'Fictional messages' })).toBeNull();
});

it('explains two-way ranking and links each research finding to its source', () => {
  render(
    <MemoryRouter>
      <ScienceEvidence />
    </MemoryRouter>
  );
  expect(screen.getByText(/compares preferences in both directions/).closest('details')).toBeNull();
  expect(screen.getByText(/never put a percentage on your chemistry/)).toBeTruthy();
  expect(screen.getByText(/opt in to Best fit for up to 72 hours/)).toBeTruthy();
  expect(screen.getByText(/You can still reply later/).closest('details')).toBeTruthy();
  const study = screen.getByText(/both people opt in to research/);
  expect(study.textContent).toMatch(/later group/);
  expect(study.textContent).toMatch(/required preferences still apply/);
  expect(study.textContent).toMatch(/don’t read chat text/);
  expect(screen.getByText(/stays private and won’t affect your chat or ranking/)).toBeTruthy();
  const articles = screen.getAllByRole('article');
  expect(articles).toHaveLength(3);
  for (const article of articles) {
    expect(within(article).getByRole('link').getAttribute('href')).toMatch(/^https:\/\//);
  }
  expect(screen.getByRole('link', { name: /matching data/ }).getAttribute('href')).toBe(
    '/privacy#matching'
  );
});
