// The landing phone and the Science walkthrough tell the same fictional story.
/** Dummy profile shown inside the manifesto phone — editorial, not a real member. */
export const PHONE_PROFILE = {
  name: 'Isha',
  age: 27,
  location: 'Hauz Khas, New Delhi',
  distanceKm: 4,
  bio: 'Chai over coffee, long walks, and books I keep promising to finish. Here for one real conversation, not a hundred maybes.',
  photos: ['/media/profile-demo/profile-1.jpg', '/media/profile-demo/profile-2.jpg'],
  vitals: ['📍 4 km away', '172 cm', 'Serious', 'Non-smoker', 'New Delhi'],
  prompts: [
    { q: 'A boundary of mine is', a: 'Phones face-down at dinner.' },
    { q: 'We’ll get along if', a: 'you can defend chai vs coffee for an hour.' },
  ],
  interests: ['Travel', 'Film', 'Coffee', 'Yoga', 'Art', 'Live music'],
} as const;

/** Whose phone this is: the Profile tab shows the owner, not the match (Isha is Aarav's match). */
export const PHONE_OWNER = {
  name: 'Aarav',
  age: 29,
  photo: '/media/profile-demo/profile-male-1.jpg',
} as const;

/** A short one-connection thread for the Messages tab (mirrors the iOS chat detail). */
export const PHONE_THREAD = [
  { me: false, t: 'Your prompt about chai vs coffee... I need the full argument 😄' },
  { me: true, t: 'Chai. Not even close. I’ll die on this hill.' },
  { me: false, t: 'Respect. First date = chai tapri then?' },
  { me: true, t: 'Hauz Khas, Sunday, 5pm. I’ll bring the debate.' },
  { me: false, t: 'It’s a date 🙂' },
] as const;
