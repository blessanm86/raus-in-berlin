import type { Meta, StoryObj } from '@storybook/react-vite';
import { TicketTheme } from './components/TicketTheme';

function Foundations() {
  const palette = [
    ['Paper', '--tw-paper', '#f0e9df'],
    ['Plum / ink', '--tw-ink', '#402239'],
    ['Hero coral', '--tw-coral', '#e95448'],
    ['Butter', '--tw-butter', '#f7cf6a'],
    ['Rose', '--tw-rose', '#dfadae'],
    ['Lavender', '--tw-lavender', '#c9c0dd'],
    ['Ticket coral', '--tw-ticket-coral', '#e85b4e'],
    ['Logo accent', '--tw-logo-accent', '#e85043'],
    ['Keyboard focus', '--tw-focus', '#268cff'],
  ];
  return (
    <TicketTheme>
      <main className="space-y-6" style={{ maxWidth: 1120, margin: 'auto', padding: 32 }}>
        <h1 style={{ fontSize: 56 }}>Ticket Wall foundations</h1>
        <p>
          The original direction 03 palette and system font stacks. All artwork is HTML, CSS, and
          text.
        </p>
        <h2>Colors</h2>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
            gap: 16,
          }}
        >
          {palette.map(([name, token, hex]) => (
            <div key={token} style={{ border: '1px solid var(--tw-ink)' }}>
              <div
                style={{
                  background: `var(${token})`,
                  height: 96,
                  borderBottom: '1px solid var(--tw-ink)',
                }}
              />
              <div style={{ padding: 12 }}>
                <strong>{name}</strong>
                <p style={{ margin: '8px 0', fontFamily: 'monospace' }}>
                  {hex}
                  <br />
                  {token}
                </p>
              </div>
            </div>
          ))}
        </div>
        <h2>Typography</h2>
        <p style={{ fontFamily: 'var(--tw-display-font)', fontSize: 56, lineHeight: 1 }}>
          YOUR NEXT GOOD NIGHT.
        </p>
        <p>
          <strong>Display:</strong> Impact → Arial Narrow → Arial → sans-serif. Artwork uses Impact
          → sans-serif.
        </p>
        <p style={{ fontFamily: 'var(--tw-body-font)', fontSize: 20 }}>
          Your city. Your scene. Your next ticket out of the ordinary.
        </p>
        <p>
          <strong>Body:</strong> Arial → Helvetica → sans-serif.
        </p>
        <p style={{ fontFamily: 'var(--tw-code-font)', letterSpacing: 2 }}>
          BER / 0003 · ADMIT YOURSELF
        </p>
        <p>
          <strong>Serials and ticket labels:</strong> system monospace.
        </p>
        <p>
          No font binaries were supplied by the original Site. Impact must be installed on the
          viewing device; fallback typography can change line breaks and card heights. Choosing a
          licensed, self-hosted webfont is a later design decision.
        </p>
        <h2>Responsive baseline</h2>
        <p>
          Four columns above 1100px, two at 701–1100px, one at 700px and below. The decorative hero
          ticket hides on mobile.
        </p>
      </main>
    </TicketTheme>
  );
}

const meta = {
  tags: ['!test', 'design-experiment'],
  title: 'Design Experiments/Ticket Wall/Foundations',
  component: Foundations,
  parameters: { a11y: { test: 'todo' }, layout: 'fullscreen' },
} satisfies Meta<typeof Foundations>;
export default meta;
type Story = StoryObj<typeof meta>;
export const PaletteAndType: Story = {};
