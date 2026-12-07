export interface TicketHeroProps {
  eyebrow: string;
  title?: string;
  description?: string;
}

export function HeroTicket() {
  return (
    <div className="tw-ticket-art" aria-hidden="true">
      <span>ADMIT YOURSELF</span>
      <b>
        OUT
        <br />
        OUT ↗
      </b>
      <small>BERLIN / THIS WEEKEND</small>
    </div>
  );
}

export function TicketHero({
  eyebrow,
  title = 'YOUR NEXT\nGOOD NIGHT.',
  description = 'Your city. Your scene. Your next ticket out of the ordinary.',
}: TicketHeroProps) {
  return (
    <section className="tw-hero grid items-center">
      <div>
        <p className="tw-eyebrow flex items-center gap-6">
          BERLIN · {eyebrow} <span aria-hidden="true">↗</span>
        </p>
        <h1 className="tw-hero-title font-display">
          {title.split('\n').map((line, index) => (
            <span key={index}>
              {index > 0 && <br />}
              {line}
            </span>
          ))}
        </h1>
        <p className="tw-hero-description">{description}</p>
      </div>
      <div className="tw-hero-art hidden items-center justify-center min-[701px]:flex">
        <HeroTicket />
      </div>
    </section>
  );
}
