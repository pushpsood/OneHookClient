import { PHONE_OWNER, PHONE_PROFILE, PHONE_THREAD } from '../common/phone-demo';

// Aarav owns this phone. His portrait never belongs to an incoming like.
export const viewer = PHONE_OWNER;
export const isha = {
  name: PHONE_PROFILE.name,
  age: PHONE_PROFILE.age,
  photo: PHONE_PROFILE.photos[0],
  bio: PHONE_PROFILE.bio,
  distance: PHONE_PROFILE.distanceKm,
  reason: 'They both love live music.',
  goal: 'Marriage',
  radius: 20,
  ready: true,
  language: false,
  interest: true,
  messages: PHONE_THREAD.slice(0, 3),
} as const;
export const tara = {
  name: 'Tara',
  age: 28,
  // Temporary second portrait from the landing page, replace with the final demo photo here.
  photo:
    '/media/photodune-33277756-pleased-redhead-woman-student-watches-training-webinar-1600.jpg',
  bio: 'I read Hindi poetry, plan weekend hikes and always pack more snacks than I need.',
  distance: 3,
  reason: 'They both speak Hindi.',
  goal: 'Partnership',
  radius: 18,
  ready: true,
  language: true,
  interest: false,
  messages: [
    { me: false, t: 'You read Hindi poetry too? Who should I read next?' },
    { me: true, t: 'Gulzar. I’ll trade you a poem for a hiking spot.' },
    { me: false, t: 'Deal. Have you walked the Ridge at sunrise?' },
  ],
} as const;

export type Candidate = typeof isha | typeof tara;
export type Priority = 'interest' | 'language';
export type ExampleSettings = { priority: Priority; radius: number; requireMarriage: boolean };
export const initialSettings: ExampleSettings = {
  priority: 'interest',
  radius: 6,
  requireMarriage: false,
};

// All four women liked Aarav. Diya and Naina demonstrate exclusions even at the widest setting.
const likes = [
  isha,
  tara,
  {
    name: 'Diya',
    distance: 6,
    goal: 'Marriage',
    reason: 'They both love live music.',
    radius: 4,
    ready: true,
    language: true,
    interest: true,
  },
  {
    name: 'Naina',
    distance: 2,
    radius: 20,
    goal: 'Marriage',
    ready: false,
    reason: 'They both speak Hindi.',
    language: true,
    interest: true,
  },
] as const;

export function exampleIntroductions(priority: Priority, radius: number, requireMarriage = false) {
  return likes
    .map((person) => {
      // Check eligibility on BOTH sides first. No score can reinstate an excluded person.
      const exclusion = !person.ready
        ? 'Her introduction window has ended.'
        : person.distance > person.radius
          ? 'Her distance limit is ' + person.radius + ' km.'
          : person.distance > radius
            ? 'Outside Aarav’s distance limit.'
            : requireMarriage && person.goal !== 'Marriage'
              ? 'She chose partnership. Aarav requires marriage.'
              : undefined;
      const profile = 'photo' in person ? person : undefined;
      if (exclusion) {
        return {
          name: person.name,
          distance: person.distance,
          fits: false as const,
          explanation: exclusion,
          score: 0,
        };
      }

      // One priority counts twice. In this example Aarav meets one of two soft preferences
      // for both women, so changing his priority is the only ranking variable.
      const hisFit =
        (1 + Number(person.language) + Number(person.interest) + Number(person[priority])) / 5;
      const herFit = (1 + 1) / (2 + 2);
      const score = (2 * hisFit * herFit) / (hisFit + herFit);
      return {
        name: person.name,
        distance: person.distance,
        fits: true as const,
        profile,
        score,
        explanation: person.reason,
      };
    })
    .sort((a, b) => Number(b.fits) - Number(a.fits) || b.score - a.score);
}
