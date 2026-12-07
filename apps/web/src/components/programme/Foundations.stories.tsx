import type { Meta, StoryObj } from '@storybook/react-vite';
import { ComponentPreview } from './StoryPreview';
import tokens from '../../design/tokens.json';

function Foundations({
  section = 'colours',
}: {
  section?: 'colours' | 'primitives' | 'typography' | 'layout';
}) {
  const swatches =
    section === 'primitives'
      ? Object.entries(tokens.primitives.color).map(([name, value]) => [
          name,
          `--base-color-${name}`,
          value,
        ])
      : Object.keys(tokens.themes.dark).map((name) => [
          name,
          `--color-${name}`,
          'Theme-dependent semantic role',
        ]);
  return (
    <ComponentPreview>
      <main style={{ display: 'grid', gap: 24 }}>
        <h1 style={{ font: 'var(--type-display)', letterSpacing: 'var(--type-display-tracking)' }}>
          Programme foundations
        </h1>
        {section === 'colours' || section === 'primitives' ? (
          <>
            <p>
              {section === 'primitives'
                ? 'Base palette: raw values live only in the token source. Components consume semantic roles.'
                : 'Semantic colours: use the Theme toolbar to compare dark and light mappings. Components keep the same role names in either mode.'}
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 20,
              }}
            >
              {swatches.map(([name, token, value]) => (
                <figure key={token} style={{ margin: 0 }}>
                  <div
                    aria-hidden="true"
                    style={{
                      background: `var(${token})`,
                      height: 88,
                      border: '1px solid var(--color-border-control)',
                    }}
                  />
                  <figcaption style={{ paddingTop: 8, overflowWrap: 'anywhere' }}>
                    <strong>{name}</strong>
                    <br />
                    <code>{token}</code>
                    <br />
                    {value}
                  </figcaption>
                </figure>
              ))}
            </div>
          </>
        ) : section === 'typography' ? (
          <>
            <p>
              Each semantic style combines family, size, weight, line height and tracking. Sizes use
              rem; responsive mappings live in the token source, independently of colour mode.
            </p>
            {Object.keys(tokens.typography).map((role) => (
              <section
                key={role}
                style={{ borderTop: '1px solid var(--color-border-subtle)', paddingTop: 16 }}
              >
                <h2 style={{ font: 'var(--type-label)' }}>{role}</h2>
                <p
                  style={{
                    font: `var(--type-${role})`,
                    letterSpacing: `var(--type-${role}-tracking)`,
                    overflowWrap: 'anywhere',
                  }}
                >
                  Your next good night in Berlin.
                </p>
              </section>
            ))}
          </>
        ) : (
          <>
            <p>
              A centred 1160px shell with 42px side padding, reducing to 20px on phones. At 950px
              the venue column narrows; at 650px it moves under the name and dates become sticky
              strips.
            </p>
            <p>
              Text/background token pairs meet at least 4.5:1 contrast. Control boundaries and focus
              indicators meet at least 3:1 against their surrounding surfaces. Selected filters also
              use an underline and weight, alongside colour and native radio state.
            </p>
            <p>
              Typography uses rem, flexible rows and wrapping. Accessibility stories exercise a
              320px viewport, doubled text and WCAG text-spacing overrides. Storybook axe checks run
              in both themes; automated checks supplement keyboard and visual review.
            </p>
          </>
        )}
      </main>
    </ComponentPreview>
  );
}
const meta = {
  title: 'Foundations/After Dark',
  component: Foundations,
  args: { section: 'colours' },
} satisfies Meta<typeof Foundations>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Colours: Story = {};
export const Primitives: Story = { args: { section: 'primitives' } };
export const Typography: Story = { args: { section: 'typography' } };
export const LayoutAndAccessibility: Story = { args: { section: 'layout' } };
