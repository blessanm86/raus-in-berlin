import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, userEvent, within, waitFor } from 'storybook/test';
import { FilterConcepts, referenceDay } from './FilterConcepts';
import { filterCatalogue, filterVenues, filterOracle as oracle } from './filter-control-fixture';

const meta = {
  title: 'Pages/Filter proposal',
  component: FilterConcepts,
  args: { catalogue: filterCatalogue, venues: filterVenues },
  parameters: {
    docs: {
      description: {
        component: `Production filter controls with ten synthetic events, frozen at ${filterCatalogue.referenceDate}. Cases distinguish venue union, type/genre intersection, unclassified and ongoing events, dates, search and draft state. Expected IDs are explicit rather than calculated with the matcher. Published Programme remains a full saved-data visual reference; full source inventory and actual page integration are checked by build/unit/production tests. URL state is exercised on the built homepage.`,
      },
    },
  },
} satisfies Meta<typeof FilterConcepts>;
export default meta;
type Story = StoryObj<typeof meta>;

function expectRows(canvasElement: HTMLElement, expected: readonly string[]) {
  const count = expected.length;
  expect(
    within(canvasElement.querySelector<HTMLElement>('.fp-result')!).getByRole('status'),
    'applied result count',
  ).toHaveTextContent(new RegExp(`^${count} ${count === 1 ? 'event' : 'events'}$`));
  const rows = [...canvasElement.querySelectorAll<HTMLElement>('.wg-days [data-event-id]')];
  expect(rows.map((row) => row.dataset.eventId).sort(), 'filtered event IDs').toEqual(
    [...expected].sort(),
  );
  for (const row of rows) expect(row).toBeVisible();
}
function pending(canvasElement: HTMLElement, count: number) {
  const button = within(canvasElement).getByRole('button', { name: /^Show \d+ events$/ });
  expect(button, 'draft result count').toHaveTextContent(new RegExp(`^Show ${count} events$`));
  return button;
}
export const Default: Story = {
  play: async ({ canvasElement }) => {
    expectRows(canvasElement, oracle.all);
    expect(canvasElement.querySelector('[data-event-id="fixture:07"] .wg-event-genre')).toBeNull();
  },
};
export const VenuesOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    expect(canvas.getByRole('dialog', { name: 'Venues' })).toBeVisible();
    expect(canvas.getAllByRole('checkbox')).toHaveLength(3);
    expectRows(canvasElement, oracle.all);
  },
};
export const TypesOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Event type$/ }));
    expect(canvas.getByRole('checkbox', { name: /^Concert$/ })).toBeVisible();
    expect(canvas.queryByRole('checkbox', { name: /^Rock$/ })).not.toBeInTheDocument();
    expectRows(canvasElement, oracle.all);
  },
};
export const GenresOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Genre$/ }));
    expect(canvas.getByRole('checkbox', { name: /^Rock$/ })).toBeVisible();
    expect(canvas.queryByRole('checkbox', { name: /^Concert$/ })).not.toBeInTheDocument();
    expectRows(canvasElement, oracle.all);
  },
};
export const IndependentTypeAndGenre: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Genre$/ }));
    expect(canvas.queryByRole('button', { name: 'Clear genre' })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Rock' }));
    await userEvent.click(pending(canvasElement, 3));
    expectRows(canvasElement, oracle.rock);
    await userEvent.click(canvas.getByRole('button', { name: /^Event type$/ }));
    const types = within(await canvas.findByRole('dialog', { name: 'Event type' }));
    const concert = await types.findByRole('checkbox', { name: 'Concert' });
    // Base UI can retain the closing genre popup until its exit lifecycle settles.
    // A persistently leaked genre option must still fail this exact DOM assertion.
    await waitFor(() =>
      expect(canvas.queryByRole('checkbox', { name: 'Rock' })).not.toBeInTheDocument(),
    );
    await userEvent.click(concert);
    await userEvent.click(pending(canvasElement, 2));
    expectRows(canvasElement, oracle.rockConcert);
    await userEvent.click(canvas.getByRole('button', { name: /^Event type/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Clear event type' }));
    const apply = pending(canvasElement, 3);
    expect(apply, 'clear action returns focus to Apply').toHaveFocus();
    await userEvent.click(apply);
    expectRows(canvasElement, oracle.rock);
    expect(canvas.getByRole('button', { name: 'Remove Rock filter' })).toBeVisible();
    expect(canvas.queryByRole('button', { name: 'Remove Concert filter' })).not.toBeInTheDocument();
    await userEvent.click(canvas.getByRole('button', { name: /^Genre/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Clear genre' }));
    await userEvent.keyboard('{Escape}');
    expectRows(canvasElement, oracle.rock);
    await userEvent.click(canvas.getByRole('button', { name: /^Genre/ }));
    expect(canvas.getByRole('checkbox', { name: 'Rock' })).toBeChecked();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear genre' }));
    await userEvent.click(pending(canvasElement, 10));
    expectRows(canvasElement, oracle.all);
  },
};
export const DatesOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Choose dates' }));
    expect(canvas.getByRole('dialog', { name: 'Choose dates' })).toBeVisible();
    expectRows(canvasElement, oracle.all);
  },
};
export const MultipleVenuesAndCancel: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Astra Kulturhaus' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Badehaus' }));
    pending(canvasElement, 7); // One event belongs to both venues: union, not 4 + 4.
    expectRows(canvasElement, oracle.all);
    await userEvent.click(canvas.getByRole('button', { name: 'Cancel venues changes' }));
    expectRows(canvasElement, oracle.all);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    expect(canvas.getByRole('checkbox', { name: 'Astra Kulturhaus' })).not.toBeChecked();
    expect(canvas.getByRole('checkbox', { name: 'Badehaus' })).not.toBeChecked();
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Astra Kulturhaus' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Badehaus' }));
    await userEvent.click(pending(canvasElement, 7));
    expectRows(canvasElement, oracle.venueUnion);
    await userEvent.click(canvas.getByRole('button', { name: 'Remove Badehaus filter' }));
    expectRows(canvasElement, oracle.astra);
  },
};
export const VenueSearch: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    await userEvent.type(canvas.getByRole('searchbox', { name: 'Find a venue' }), 'Astra');
    expect(canvas.getByRole('checkbox', { name: 'Astra Kulturhaus' })).toBeVisible();
    expect(canvas.queryByRole('checkbox', { name: 'Badehaus' })).not.toBeInTheDocument();
    expect(canvas.queryByRole('checkbox', { name: 'Fixture Theatre' })).not.toBeInTheDocument();
    expectRows(canvasElement, oracle.all);
  },
};
export const SearchAndRecovery: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const search = canvas.getByRole('searchbox', { name: 'Search events or venues' });
    await userEvent.type(search, 'Quartz');
    expectRows(canvasElement, oracle.quartz);
    await userEvent.clear(search);
    await userEvent.type(search, 'Badehaus');
    expectRows(canvasElement, oracle.badehaus);
    await userEvent.clear(search);
    await userEvent.type(search, 'no-show-with-this-name');
    expectRows(canvasElement, []);
    expect(canvas.getByRole('heading', { name: 'No matching listings' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Show all upcoming events' }));
    expectRows(canvasElement, oracle.all);
    expect(search).toHaveValue('');
  },
};
export const DatesAndScopedClearing: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: 'Choose dates' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Today' }));
    await userEvent.click(canvas.getByRole('button', { name: 'Apply dates' }));
    expectRows(canvasElement, oracle.today);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Badehaus' }));
    await userEvent.click(pending(canvasElement, 3));
    expectRows(canvasElement, oracle.todayBadehaus);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues/ }));
    await userEvent.click(canvas.getByRole('button', { name: 'Clear venues' }));
    await userEvent.click(pending(canvasElement, 5));
    expectRows(canvasElement, oracle.today);
    expect(canvas.getByRole('button', { name: 'Choose dates 1' })).toBeVisible();
    await userEvent.click(canvas.getByRole('button', { name: 'Clear date filter: Today' }));
    expectRows(canvasElement, oracle.all);
  },
};
export const EscapeDiscardsDraft: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Badehaus' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(canvas.getByRole('button', { name: /^Venues$/ })).toHaveFocus());
    expectRows(canvasElement, oracle.all);
    await userEvent.click(canvas.getByRole('button', { name: /^Venues$/ }));
    expect(canvas.getByRole('checkbox', { name: 'Badehaus' })).not.toBeChecked();
  },
};

export const DateOpenCloseKeepsLayout: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const scrollbar = document.createElement('style');
    scrollbar.textContent = 'html { overflow-y: scroll; } ::-webkit-scrollbar { width: 16px; }';
    document.head.append(scrollbar);
    const previousScroll = window.scrollY;
    const shell = canvasElement.querySelector<HTMLElement>('.wg-shell')!;
    const measure = () => {
      const rect = shell.getBoundingClientRect();
      return { x: rect.x, width: rect.width, scrollY: window.scrollY };
    };
    const stable = (before: ReturnType<typeof measure>) => {
      const after = measure();
      expect(Math.abs(after.x - before.x)).toBeLessThan(0.5);
      expect(Math.abs(after.width - before.width)).toBeLessThan(0.5);
      expect(Math.abs(after.scrollY - before.scrollY)).toBeLessThan(0.5);
    };
    try {
      window.scrollTo(0, 120);
      expect(window.scrollY, 'exercise a genuinely scrolled page').toBeGreaterThan(0);
      // The browser launch keeps classic scrollbars visible: this would catch the old 8px shift.
      expect(window.innerWidth - document.documentElement.clientWidth).toBeGreaterThan(0);
      const before = measure();
      await userEvent.click(canvas.getByRole('button', { name: 'Choose dates' }));
      await canvas.findByRole('dialog', { name: 'Choose dates' });
      stable(before);
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(canvas.queryByRole('dialog')).not.toBeInTheDocument());
      stable(before);
    } finally {
      scrollbar.remove();
      window.scrollTo(0, previousScroll);
    }
  },
};

export const DatesAnchoredAndDismissed: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const trigger = canvas.getByRole('button', { name: 'Choose dates' });
    await userEvent.click(trigger);
    const popup = await canvas.findByRole('dialog', { name: 'Choose dates' });
    const positioner = popup.parentElement!;
    await waitFor(() => {
      expect(['top', 'bottom']).toContain(positioner.dataset.side);
      const anchor = trigger.getBoundingClientRect();
      const panel = popup.getBoundingClientRect();
      const gap =
        positioner.dataset.side === 'bottom'
          ? panel.top - anchor.bottom
          : anchor.top - panel.bottom;
      expect(Math.abs(gap - 8)).toBeLessThan(1);
      expect(panel.left).toBeGreaterThanOrEqual(0);
      expect(panel.right).toBeLessThanOrEqual(window.innerWidth);
    });
    expect(popup).not.toHaveAttribute('aria-modal', 'true');
    expect(canvasElement.querySelector('.cd-backdrop')).toBeNull();
    await userEvent.click(within(popup).getByRole('button', { name: 'Tomorrow' }));
    await userEvent.click(canvas.getByRole('button', { name: /^Event type$/ }));
    await waitFor(() =>
      expect(canvas.queryByRole('dialog', { name: 'Choose dates' })).not.toBeInTheDocument(),
    );
    expect(canvas.getByRole('dialog', { name: 'Event type' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(trigger);
    expect(canvas.getByRole('button', { name: 'Apply dates' })).toBeDisabled();
  },
};

/** Full saved programme remains available for visual inspection; it adds no unique automated protection. */
export const PublishedProgramme: Story = {
  tags: ['!test'],
  render: () => <FilterConcepts />,
  parameters: {
    docs: {
      description: {
        story: `Synthetic programme, frozen at ${referenceDay}. Manual visual reference for the filter controls.`,
      },
    },
  },
};
