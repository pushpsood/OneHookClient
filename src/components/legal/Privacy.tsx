import React from 'react';
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { motion } from 'motion/react';
import { SiteHeader } from '../common/SiteHeader';
import { SiteFooter } from '../common/SiteFooter';
import { Seo } from '../common/Seo';
import { ROUTE_SEO } from '../../config/seo-routes';

/** Anchor the apply-with-video consent checkbox links to (onehook.club/privacy#admissions-assist). */
export const ADMISSIONS_ASSIST_ANCHOR = 'admissions-assist';
/** Linked from the in-app report flow and docs/MODERATION.md (`/privacy#reporting-safety`). */
export const REPORTING_SAFETY_ANCHOR = 'reporting-safety';
/** Research and model training (`/privacy#research`), mirrored by the in-app research consent. */
export const RESEARCH_ANCHOR = 'research';

export function Privacy() {
  const location = useLocation();

  // Deep links such as /privacy#admissions-assist (from the in-app consent checkbox) land on that
  // section once it is laid out; the app-wide ScrollToTop leaves hashed navigations alone.
  useEffect(() => {
    if (!location.hash) return;
    const id = decodeURIComponent(location.hash.slice(1));
    const raf = requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, [location.hash]);

  return (
    <div className="min-h-screen bg-white">
      <Seo {...ROUTE_SEO['/privacy']} path="/privacy" />
      {/* Navigation */}
      <SiteHeader pageTitle="Privacy" />

      {/* Hero Section */}
      <section className="py-16 px-6 bg-gradient-to-b from-bg to-white">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="max-w-4xl mx-auto"
        >
          <h1 className="text-5xl md:text-6xl font-serif italic tracking-tight mb-6">
            Privacy Policy
          </h1>
          <p className="text-lg opacity-60">
            Last updated: December 19, 2026
            <br />
            Effective from: May 23, 2026
          </p>
        </motion.div>
      </section>

      {/* Content */}
      <section className="py-24 px-6">
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="max-w-4xl mx-auto space-y-12"
        >
          {/* Introduction */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">1. Introduction</h2>
            <p className="text-lg opacity-70 leading-relaxed">
              OneHook ("we," "us," "our," or "Company") is committed to protecting your privacy and
              ensuring you have a positive experience on our platform. This Privacy Policy explains
              our information practices, what data we collect, how we use it, and your rights
              regarding your personal information.
            </p>
            <p className="text-lg opacity-70 leading-relaxed mt-4">
              We operate under the principle of <strong>data minimization</strong>: we collect only
              what is necessary to provide our services, and we protect your data with
              industry-leading security measures.
            </p>
          </div>

          {/* Data We Collect */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">2. Information We Collect</h2>

            <h3 className="text-2xl font-bold mb-3 mt-6">Account Information</h3>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>Email address</li>
              <li>Name and date of birth (required; your age is calculated from it and is never stored separately)</li>
              <li>
                Birth time, time zone and birthplace (optional; see{' '}
                <a href="#birth-details" className="underline" data-track-exempt="duplicate: in-page anchor; the privacy screen view is already tracked">Date of birth and traditional compatibility</a>)
              </li>
              <li>Location, including coordinates used to calculate distance for matching</li>
              <li>Profile photos, videos, and audio (encrypted storage)</li>
              <li>Profile details, bio, and interests</li>
              <li>Preferences, including any dealbreakers, introduction goals and priorities you choose</li>
              <li>Sexual orientation (optional, for matching)</li>
            </ul>

            <h3 className="text-2xl font-bold mb-3 mt-6">Signing in with Apple or Google</h3>
            <p className="opacity-70 mb-3">
              Linking Apple or Google is optional. If you link one, we keep:
            </p>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>
                Your Apple or Google account ID, and the email address it shares with us (with Apple,
                this can be a Hide My Email address)
              </li>
              <li>
                A token Apple or Google issues to OneHook, stored encrypted. We use it for one thing only:
                to end OneHook&apos;s access to your Apple or Google account. We never use it to read
                anything from your Apple or Google account.
              </li>
            </ul>
            <p className="opacity-70 mt-3">
              When you unlink Apple or Google, or delete your OneHook account, we remove the link. Where we
              hold a token for it, we also tell Apple or Google to end OneHook&apos;s access and delete the
              token, so OneHook no longer appears as connected in your Apple ID or Google Account
              settings. Where we don&apos;t (for example, a link made before we started keeping these
              tokens), you can remove OneHook from those settings yourself. If you disconnect OneHook from
              your Apple ID settings or delete your Apple account, Apple tells us and we remove the link.
            </p>

            <h3 className="text-2xl font-bold mb-3 mt-6">Usage Information</h3>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>Account-linked activity, including profile views, likes, passes and messaging frequency</li>
              <li>App performance metrics</li>
              <li>Device type and operating system</li>
              <li>IP address for security and abuse prevention</li>
            </ul>

            <h3 className="text-2xl font-bold mb-3 mt-6">Communication Data</h3>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>Messages between matched users (end-to-end encrypted)</li>
              <li>Support inquiries and responses</li>
              <li>
                Your device encrypts private messages before sending. If you choose to share a
                copy in a report or send selected excerpts to Mr OneHook, we receive the content
                you share separately.
              </li>
              <li>
                If you use the public Mr OneHook assistant, we send your conversation and the
                gender and dating preferences you enter there to the assistant service to answer
                your questions. Using it does not opt you in to Best fit.
              </li>
            </ul>
          </div>

          {/* How We Use Data */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">3. How We Use Your Information</h2>
            <div className="bg-bg p-6 rounded-lg border border-border mt-4 space-y-4">
              <div>
                <h4 className="font-bold mb-2">✓ To Provide Our Service</h4>
                <p className="opacity-70">
                  Creating your profile, matching with other users, facilitating communication
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">✓ To Improve Security</h4>
                <p className="opacity-70">
                  Fraud detection, preventing unauthorized access, protecting user safety
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">✓ To Enhance the Platform</h4>
                <p className="opacity-70">
                  Usage and performance analytics, which may be linked to account or conversation IDs, to measure features and fix problems
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">✓ To Communicate with You</h4>
                <p className="opacity-70">
                  Important account notifications, policy updates, security alerts (opt-out
                  available for non-critical)
                </p>
              </div>
              <div id="matching" className="scroll-mt-28">
                <h4 className="font-bold mb-2">How matching and Best fit use your data</h4>
                <div className="opacity-70 space-y-3">
                  <p>
                    <strong>Finding people.</strong> We compare profiles with preferences in both
                    directions. We use age, gender preferences, location, visibility, verification,
                    activity, blocks, passes and previous connections to decide who can appear.
                    We calculate distance from stored coordinates. Matching cards may show an
                    approximate distance. We use your settings and the filters available on your plan.
                  </p>
                  <p>
                    <strong>Ordering Discover.</strong> Profile views, likes, recent activity,
                    distance, popularity, paid boosts and optional traditional compatibility can
                    influence suggestions. We can convert profile text and requests you give
                    Mr OneHook into numerical representations to find similar profiles.
                    A suggestion alone does not mean the other person has liked you.
                  </p>
                  <p>
                    <strong>Choosing Best fit.</strong> Under Likes, select Best fit in the Sort menu
                    and opt in for up to 72 hours. We store when you joined, the expiry, an identifier
                    for that window, your availability version, your goal setting, and any dating goal and
                    priorities you select. We associate likes with the window in which you sent them.
                    We also store a single-use permission with a random identifier and an expiry.
                    Opening a Best fit chat requires both permissions to be valid at that moment.
                    A person you like may learn that you both opted in and that you share a profile
                    interest. We do not show them your private goal, ranked score, priorities or
                    exact filter settings. You can leave your goal open, prefer it or require a match.
                    If either person requires the same goal, both need an active window with the
                    same specific answer for Discover and Likes. Someone who requires a particular
                    goal may therefore infer yours from seeing you.
                  </p>
                  <p>
                    <strong>Building your list.</strong> Both people must have opted in. Best fit
                    considers pending likes sent during the sender’s current window and checks
                    requirements on both sides. We compare the remaining preferences and goals
                    in both directions, giving extra weight to up to three priorities per person.
                    For large lists, we may briefly keep the ordered account IDs in server memory.
                    We reuse that order for up to 20 seconds, check for changes on every page and
                    remove expired entries on a 20-second schedule.
                    Boosts, roses and traditional compatibility do not improve this ranking.
                    You choose whether to like back. We check availability again before opening a chat.
                    During your window, Discover also gives priority to people who opted in and
                    compares preferences both ways. Discover can still show other eligible people,
                    including people who haven’t liked you.
                  </p>
                  <p>
                    <strong>Stopping introductions.</strong> Choose Stop introductions in the
                    same menu’s Best fit view. This deletes your window, goal and priority selections.
                    Expired windows stop qualifying immediately. An hourly cleanup removes expired
                    and invalidated records. Leaving matching also removes your window when your
                    matching data is erased. Opting in again starts a new window. Earlier likes
                    do not qualify again. Stopping keeps your ordinary likes, preferences and
                    existing conversations. It withdraws permission for a Best fit chat that hasn’t
                    opened yet, even if you already liked back. An expired permission is unusable
                    immediately and is removed automatically.
                  </p>
                  <p>
                    <strong>Measuring results.</strong> We can link interaction, account, match,
                    sender and message identifiers and timestamps to count confirmed conversations
                    and whether both people sent a message within 72 hours. We keep these records
                    separately from your introduction window, as described in section 9.
                    We record when you join, the algorithm version, the ranking settings version
                    and list sizes for Best fit and Discover. We use these versions to compare
                    how often introductions lead to a conversation where both people reply.
                    For Best fit, the apps may also report that you expanded the list or saw a card
                    at a particular position. Those reports include your account ID and time.
                    They omit the invitation key and the identity of the person on that card.
                    If you like back in Best fit, we can link both account IDs, a choice identifier
                    and a broad score range to the outcome. This helps us test how well the ranking
                    works. Matching data erasure covers these observations for either person.
                    We exclude permission identifiers, deadlines and availability versions from
                    these analytics. We do not use private match chat text to rank introductions.
                    Reporting a conversation is covered in section 5.
                  </p>
                  <p>
                    <strong>Research on Best fit.</strong> To test changes to the order of Best fit,
                    we use pairs where both people opted in to “Help improve OneHook” before the
                    study period. We check consent again before using the results. We use
                    pseudonymous identifiers to count whether both people sent a message within
                    72 hours of a confirmed introduction, grouped by score range. We leave out
                    groups with fewer than 20 pairs. Chat text and private feedback are excluded.
                    Section 10 explains how to change your research choice.
                  </p>
                  <p>
                    <strong>Optional matching performance reports.</strong> You can turn on
                    “Share matching load times” in Settings on the web or Profile in the app.
                    It starts off on each browser or device. Reports tell us which platform and
                    screen you used, whether a list showed a card, was empty or failed, whether
                    you loaded more, and how long the list, first usable profile and photo took
                    to load. They cover Discover, Search, Likes and Best fit. We authenticate the
                    request and check for duplicates. We send only the screen, platform, result
                    and timing measurements to our performance monitoring service, without names,
                    account or profile IDs, photos, messages, search terms or dating preferences.
                    You can stop future reports at any time. This setting is separate from research consent.
                  </p>
                  <p>
                    <strong>Optional private feedback.</strong> In the first 30 days of an active
                    discovery chat, you can tell OneHook whether you would choose to keep talking.
                    Skip the question or update your answer in chat details. We store your yes or no
                    with your account ID, conversation ID and submission time in Matching. We count
                    responses and mutual yes answers to evaluate introductions. We never show your
                    answer to the other person, send it to interaction analytics or use it to change
                    your chat or ranking. An hourly cleanup removes answers after 30 days from the
                    first response. Deleting either account or erasing either matching profile also
                    removes the linked answers.
                  </p>
                  <a href="/science#best-fit" className="inline-block underline"
                    data-track-exempt="duplicate: in-page policy reference covered by the privacy screen view">
                    Try the fictional Best fit example
                  </a>
                </div>
              </div>
              <div id="birth-details" className="scroll-mt-28">
                <h4 className="font-bold mb-2">✓ Date of Birth and Traditional Compatibility</h4>
                <div className="opacity-70 space-y-2">
                  <p>
                    <strong>Date of birth.</strong> You give it once, at sign-up. We use it to show your age
                    (calculated fresh every time, never stored as a separate number), to keep OneHook adults-only
                    (18+), and for age preferences in matching. Other members see your age, never your date of
                    birth. You cannot change it yourself; if it is wrong, our support team can correct it after
                    checking proof such as a government ID, at most twice per account, and each correction is
                    recorded with the reason.
                  </p>
                  <p>
                    <strong>Birth time, time zone and birthplace (optional).</strong> If you add them, together
                    with your date of birth they are used for one purpose: estimating traditional compatibility
                    between members (for example Kundali, Western natal charts, Bazi and Tzolk&apos;in). The
                    result slightly changes the order in which profiles are suggested to you and to others; it
                    never hides anyone and is never shown as a score. You can add, change or remove them at any
                    time in your profile.
                  </p>
                  <p>
                    <strong>How it is handled.</strong> We store the coordinates of your birthplace rounded to
                    about 1 km, plus the place name you picked. Birth details are visible only to you. They are
                    not shared with other members, not sent to our AI recommendation service, and removed from our
                    analytics, which keep only your age at the time of an event. From these details we compute a
                    short coded summary (a few bytes) that is used only for matching. Birthplace search is
                    answered by Amazon Location Service; what you type is not stored.
                  </p>
                  <p>
                    By entering your date of birth you consent to these uses; by adding birth time or place you
                    consent to their use for traditional compatibility. You can withdraw that consent by removing
                    the optional details from your profile.
                  </p>
                </div>
              </div>
              <div>
                <h4 className="font-bold mb-2">✗ We Do NOT Use Your Data For</h4>
                <p className="opacity-70">
                  Selling your information to data brokers or using your data to market
                  third-party products. We describe automated recommendations above and the
                  separate consent for Admissions Assist in section 4.
                </p>
              </div>
            </div>
          </div>

          {/* Admissions Assist (linked from the apply-with-video consent checkbox) */}
          <div id={ADMISSIONS_ASSIST_ANCHOR} className="scroll-mt-28">
            <h2 className="text-3xl font-serif italic mb-4">
              4. Applying with a Video (Admissions Assist)
            </h2>
            <p className="text-lg opacity-70 leading-relaxed">
              OneHook is invite-only. If you don&rsquo;t have an invite, you can apply by recording a
              short video (2&ndash;3 minutes) in the app. This section explains what we collect when
              you apply, who sees it, how Admissions Assist uses it, and how long we keep it.
            </p>

            <div className="bg-bg p-6 rounded-lg border border-border mt-6 space-y-4">
              <div>
                <h4 className="font-bold mb-2">What we collect</h4>
                <ul className="list-disc list-inside space-y-1 opacity-70">
                  <li>
                    Your phone number, verified with a one-time SMS code. It is stored encrypted and
                    used to verify you and to text you the outcome and, if approved, your invite.
                  </li>
                  <li>Your application video.</li>
                  <li>An automatic transcript of what you say in the video.</li>
                  <li>
                    Quality measurements taken from the video file and transcript: length, speaking
                    time and pace, transcription confidence, filler words, resolution and bitrate.
                  </li>
                  <li>
                    Three everyday words we show you, chosen at random for each application, that we
                    ask you to say somewhere in your video.
                  </li>
                  <li>
                    To spot duplicate applications: an irreversible code made from your app&rsquo;s
                    device identifier and from the network you applied from (never the identifier or
                    your IP address itself), a fingerprint of your video file, and a fingerprint of
                    your transcript.
                  </li>
                  <li>
                    The type of your phone number (for example mobile, landline or internet-based),
                    looked up when you apply.
                  </li>
                  <li>The results of the automated checks described below.</li>
                  <li>Our reviewers&rsquo; decision and scores for your application.</li>
                  <li>
                    A record of your consent: the wording version you agreed to, when, and your app
                    version and platform.
                  </li>
                </ul>
              </div>
              <div>
                <h4 className="font-bold mb-2">What we do not do</h4>
                <p className="opacity-70">
                  No face recognition, no facial or appearance analysis, and no emotion detection.
                  We never sell or share your application with third parties.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Automated checks</h4>
                <p className="opacity-70">
                  We run a few automated checks to help our reviewers. They only mark an application
                  for a closer look by a person: they never approve or reject anyone, and their
                  results are not shown to you.
                </p>
                <ul className="list-disc list-inside space-y-1 opacity-70 mt-2">
                  <li>
                    <strong>Check words:</strong> we check that the three words we showed you are said
                    in your video, so we know the video was made for this application.
                  </li>
                  <li>
                    <strong>Video content:</strong> Amazon Rekognition looks at the video frames for
                    prohibited content such as nudity, violence, weapons or drugs. It looks only for
                    those kinds of content; it does not recognise your face or identity and does not
                    analyse your appearance, age, emotions or where you are looking.
                  </li>
                  <li>
                    <strong>Spoken content:</strong> we look for scam, money-request or
                    &ldquo;move off the app&rdquo; phrases in the transcript.
                  </li>
                  <li>
                    <strong>Speaking time and upload timing:</strong> we check there is enough speech
                    in the video and that it was recorded around the time you applied.
                  </li>
                  <li>
                    <strong>Duplicate applications:</strong> we compare the codes and fingerprints
                    above with other recent applications, to notice the same device being used with
                    several numbers, many applications from one network in a short time, the same
                    video uploaded again, or nearly the same words as another application. We also
                    note when a number is a landline or internet-based number rather than a mobile.
                    This compares files, text and codes, never faces or voices.
                  </li>
                </ul>
                <p className="opacity-70 mt-2">
                  The results are kept with your application for the admissions team only, are
                  deleted with it, and are never used to train Admissions Assist. If a check cannot
                  run, your application simply goes to a person to review.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Who sees your application</h4>
                <p className="opacity-70">
                  Only authorised members of OneHook&rsquo;s admissions team. Your phone number is
                  masked while they review and is shown only when needed, and every time it is
                  shown is logged. Reviewer notes are never sent to you; if you are not approved, we
                  tell you the general reason category.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Transcripts and personal details</h4>
                <p className="opacity-70">
                  Videos are transcribed by Amazon Transcribe. Where it supports this (including
                  English as spoken in India), names, phone numbers, addresses and similar personal
                  details are removed, and only the redacted transcript is kept. In languages where
                  removal is not available (for example Hindi), the transcript is visible only to the
                  admissions team and is never used to train Admissions Assist.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">What Admissions Assist is</h4>
                <p className="opacity-70">
                  Admissions Assist is a model that learns from our team&rsquo;s past review
                  decisions to help reviewers work through applications. It learns from the
                  transcript text and the automatic quality measurements above, and from what
                  happened next: our reviewers&rsquo; decisions, whether an invite was used, and
                  the membership signals described below. It never sees the content of reports or
                  chats. It is not trained on the images in your video, and it is not trained on the
                  scores reviewers give while deciding. A person on our team makes every decision;
                  Admissions Assist does not approve or reject anyone on its own.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Signals from your membership</h4>
                <p className="opacity-70">
                  If you join OneHook through an application, we also use two signals from your first
                  90 days as a member to improve Admissions Assist: whether several different members
                  blocked your account, and whether a report about you was upheld by our safety team
                  (see section 5). A single block is never used on its own; it only counts when two or
                  more different members block you. We never store who blocked you or why: we keep
                  only an irreversible code for each blocker so we can count distinct members. These
                  signals are deleted if you delete your account, and they stop being used if you
                  withdraw from Admissions Assist as described below.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Your consent</h4>
                <p className="opacity-70">
                  Agreeing to the use of your video and transcript for Admissions Assist is required
                  to apply with a video. You agree by ticking the consent box in the app, which is
                  never pre-ticked; recording only unlocks after you tick it. If you don&rsquo;t want
                  to agree, you can join OneHook with an invite from a member instead.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Decisions and reapplying</h4>
                <p className="opacity-70">
                  If you are approved, we text you an invite code, valid for 14 days. If you are not
                  approved, you can apply again after 6 months, and the app shows you the date. The
                  same applies if the uploaded file is not a recording made in our app (for example,
                  the wrong length or format).
                </p>
                <p className="opacity-70 mt-2">
                  If you join OneHook another way while your application is open (for example, with
                  an invite from a member), we close your application and link it to your new
                  account, so it is deleted with your account. We don&rsquo;t text you about it.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">How long we keep it</h4>
                <ul className="list-disc list-inside space-y-1 opacity-70">
                  <li>
                    Not approved, withdrawn or expired: the video and transcript are deleted 90 days
                    after the decision.
                  </li>
                  <li>
                    Approved: the video and transcript are deleted 30 days after you use your invite.
                  </li>
                  <li>
                    The codes and fingerprints used to spot duplicate applications are compared for
                    180 days and then deleted automatically; the copies kept with your application
                    are deleted with it.
                  </li>
                  <li>
                    Deleting your OneHook account deletes your application, video, transcript, the
                    training records made from your application and the codes and fingerprints used
                    to spot duplicate applications. That number can apply again after 30 days, so we
                    keep an irreversible code of it for those 30 days and then delete it.
                  </li>
                  <li>
                    The training records derived from your application (transcript text,
                    measurements and decision) are kept while Admissions Assist is in use, unless
                    you withdraw your consent or ask us to delete them.
                  </li>
                </ul>
              </div>
              <div>
                <h4 className="font-bold mb-2">Withdrawing</h4>
                <p className="opacity-70">
                  You can withdraw your application in the app at any time before a decision. If
                  your video had already been uploaded, you can apply again after 60 days. To stop your video being
                  used for Admissions Assist, tap &ldquo;Stop using my video for Admissions
                  Assist&rdquo; on your application screen: we exclude your data from all future
                  training and delete the training records made from your application straight
                  away. Your application itself stays as it is. You can also email{' '}
                  <a href="mailto:privacy@onehook.club" className="text-accent font-mono">
                    privacy@onehook.club
                  </a>{' '}
                  with the phone number you applied with, and we will do the same within 30 days. A model trained before your request is not changed retroactively, but your
                  data is not used in any later training.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Where it is stored</h4>
                <p className="opacity-70">
                  Applications, transcripts and training data are encrypted and stored on Amazon Web
                  Services in India (Mumbai region). Transcription, the automated video content
                  check, SMS and model training also run on AWS in that region.
                </p>
              </div>
            </div>
          </div>

          {/* Reporting & Safety (linked from the in-app report flow) */}
          <div id={REPORTING_SAFETY_ANCHOR} className="scroll-mt-28">
            <h2 className="text-3xl font-serif italic mb-4">5. Reporting &amp; Safety</h2>
            <p className="text-lg opacity-70 leading-relaxed">
              You can report another member from a chat or their profile. This section explains what
              a report contains, the optional chat copy you can attach, who sees it, what can happen
              as a result, and how long we keep it.
            </p>

            <div className="bg-bg p-6 rounded-lg border border-border mt-6 space-y-4">
              <div>
                <h4 className="font-bold mb-2">What a report contains</h4>
                <p className="opacity-70">
                  The member you reported, the reason you chose, any description you write, the
                  conversation it relates to, the time, and whether you also blocked them. A report is
                  reviewed by people on our safety team.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Attaching a copy of your chat (optional)</h4>
                <p className="opacity-70">
                  Chats on OneHook are end-to-end encrypted, so we cannot read them. When you report
                  someone from a chat, you can choose to share a copy with our safety team by ticking a
                  box that is never pre-ticked; we only receive it if you tick it, and your report is
                  handled the same way if you don&rsquo;t. Your device decrypts and sends only the last
                  200 messages or the last 30 days of that one conversation, whichever is smaller:
                  each message&rsquo;s text, time and whether you or the other member sent it. Photos,
                  videos, voice notes and files are not included. You can preview exactly what will be
                  sent before you submit. The copy is encrypted in transit and in storage, and a
                  fingerprint of it lets us detect any change.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Who can see it</h4>
                <p className="opacity-70">
                  Only authorised members of our safety team. Reading an attached chat requires a
                  separate permission from handling reports, and every time someone opens one it is
                  recorded. We do not tell the reported member who reported them or that a chat was
                  shared.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">How reports are prioritised</h4>
                <p className="opacity-70">
                  We use automated scoring to decide which reports to look at first, based on the
                  seriousness of the reason, how many different members reported or blocked the same
                  person and how recently, how new the reported account is, and how reliable the
                  reporter&rsquo;s earlier reports proved to be. For that last point we keep a
                  pseudonymous reliability measure for each reporter, which is deleted a year after it
                  last changed. This only sets the order of the queue. A person on our team
                  makes every decision.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">What can happen</h4>
                <p className="opacity-70">
                  Depending on what we find, we may dismiss the report, warn the member, limit their
                  account, suspend it for a period, or ban it. A ban needs the agreement of two members
                  of our team. A member whose account is limited, suspended or banned can appeal, and
                  the appeal is decided by someone who did not take the original decision. We record
                  each account&rsquo;s standing (active, limited, suspended or banned) and use it to
                  control signing in and who the account is shown to.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Reports about self-harm and about minors</h4>
                <p className="opacity-70">
                  If you tell us you are worried someone may harm themselves, we treat it as a request
                  for support, not punishment, and show you support resources such as Tele-MANAS
                  (14416, India, 24x7). Reports that someone may be under 18 go straight to our
                  safety lead, and you cannot attach a chat to them.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Child sexual abuse and exploitation</h4>
                <p className="opacity-70">
                  OneHook is for adults aged 18 and over. We have zero tolerance for child sexual
                  abuse material, the grooming or sexual exploitation of a child, and any attempt to
                  contact a minor for sexual purposes. If we become aware of it, whether from a report,
                  our own review or a request from the authorities:
                </p>
                <ul className="list-disc list-inside space-y-1 opacity-70 mt-2">
                  <li>
                    We remove the content we hold, ban the accounts involved and do not tell them
                    about our report.
                  </li>
                  <li>
                    We report it to law enforcement in India as the Protection of Children from
                    Sexual Offences Act, 2012 and the Information Technology Act, 2000 require,
                    including the police and the National Cyber Crime Reporting Portal. We may also
                    report it to the National Center for Missing &amp; Exploited Children (NCMEC),
                    which can share reports with law enforcement in other countries.
                  </li>
                  <li>
                    We preserve the related information we hold, such as account and profile
                    details, photos and reports, for at least 180 days,
                    or longer if a court or authorised agency asks us to, and share it with the
                    authorities. Only our designated safety lead can access it, and it is used for
                    nothing else, including training any model.
                  </li>
                </ul>
                <p className="opacity-70 mt-2">
                  Your chats are end-to-end encrypted, so we cannot see their content unless you
                  choose to share it. If you come across such material, do not screenshot, save,
                  forward or download it, because that can itself be a crime. Report the member in the
                  app instead. You can also report directly at cybercrime.gov.in or by calling 1930.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">How long we keep it</h4>
                <ul className="list-disc list-inside space-y-1 opacity-70">
                  <li>
                    An attached chat is deleted 180 days after the case is closed, unless we must keep
                    it longer because of a legal obligation or legal proceedings.
                  </li>
                  <li>
                    If you delete your account while a case you reported is still open, we keep the
                    chat you chose to share until the case is resolved, then delete it on the same
                    schedule, so that a safety case about someone else can be completed.
                  </li>
                  <li>
                    Our record of a case keeps the reason, dates and outcome with pseudonymous
                    identifiers, so we can recognise repeated abuse. It is deleted 365 days after the
                    case is closed, unless the law requires us to keep it longer.
                  </li>
                </ul>
              </div>
              <div>
                <h4 className="font-bold mb-2">Why we can do this</h4>
                <p className="opacity-70">
                  We process reports and attached chats to keep members safe and to meet our legal
                  obligations. You can ask for the information we hold about you, but we will not
                  reveal who reported you or share an attached chat where that could put the person
                  who reported you at risk. We may share information with law enforcement where the
                  law requires it or to prevent imminent harm, and we always report suspected child
                  sexual abuse or exploitation (see above).
                </p>
              </div>
            </div>
          </div>

          {/* Data Security */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">6. Data Security & Encryption</h2>
            <div className="bg-accent/5 p-6 rounded-lg border border-accent/20 mt-4 space-y-4">
              <div>
                <h4 className="font-bold mb-2">End-to-End Encryption (E2EE)</h4>
                <p className="opacity-70">
                  Messages between matched users are end-to-end encrypted on your device before they
                  are sent. The encryption keys are generated and held on the participants&rsquo;
                  devices &mdash; never on our servers in a form we can read &mdash; so OneHook
                  relays only ciphertext and cannot decrypt or read your conversations. (Transport
                  security such as TLS 1.3 is covered under &ldquo;Data in Transit&rdquo; below; it
                  protects the connection, and is separate from the end-to-end layer above.)
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Restoring your messages on a new device</h4>
                <p className="opacity-70">
                  To let you read your earlier messages on another device, the key that opens them can
                  be kept in your OneHook passkey (in iCloud Keychain or Google Password Manager, opened
                  with Face ID, Touch ID or your device PIN, and synced end-to-end encrypted by that
                  provider) and, on iPhone and iPad, in an iCloud Keychain backup. Our servers store
                  only copies of the key locked to one of your devices, which only that device can open,
                  and a record of which of your passkeys hold the key. That record contains no key. We
                  cannot open any of them. Anyone who can use your passkey, or who controls your Apple
                  or Google account, could read your message history, so keep those accounts secure.
                  Removing a passkey from your account deletes its records on our servers; removing a
                  device deletes that device&rsquo;s copies.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Keys kept in your browser</h4>
                <p className="opacity-70">
                  On the website, your browser keeps the key in its own storage, locked with a key the
                  browser won&rsquo;t let anyone export. Software running in your browser, such as an
                  extension, could still use it. On a shared computer you can remove this
                  browser&rsquo;s message keys when you sign out.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Data at Rest</h4>
                <p className="opacity-70">
                  All data stored in our databases is encrypted using AES-256 encryption. Profile
                  photos are encrypted and separated from personally identifiable information.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Data in Transit</h4>
                <p className="opacity-70">
                  All communication between your device and our servers uses HTTPS/SSL protocols. We
                  use PINNING to prevent man-in-the-middle attacks.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Access Controls</h4>
                <p className="opacity-70">
                  Only authorized personnel can access user data, with multi-factor authentication
                  required. Access is logged and audited.
                </p>
              </div>
              <div>
                <h4 className="font-bold mb-2">Regular Security Audits</h4>
                <p className="opacity-70">
                  We conduct regular penetration testing and security audits. Vulnerabilities are
                  addressed immediately.
                </p>
              </div>
            </div>
          </div>

          {/* Third-Party Sharing */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">7. How We Share Data</h2>
            <div className="bg-red-50 p-6 rounded-lg border border-red-200 mt-4">
              <p className="font-bold text-red-900 mb-4">❌ OneHook Does NOT:</p>
              <ul className="list-disc list-inside space-y-2 text-red-800">
                <li>Sell your personal data to third parties</li>
                <li>Share data with marketing companies or data brokers</li>
                <li>Use your data to build profiles for other companies</li>
                <li>Rent or lease your data</li>
                <li>Display your precise matching coordinates on your dating profile</li>
                <li>Provide access to competitors or dating platforms</li>
              </ul>
            </div>

            <h3 className="text-2xl font-bold mb-3 mt-8">Limited Sharing Exceptions</h3>
            <p className="opacity-70 mb-4">
              We show other members profile details and interactions such as likes as part of the service, as described in section 3. Other disclosures are limited to the following circumstances.
            </p>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>
                <strong>Legal Requirements:</strong> If required by law or court order (we will
                notify you unless prohibited)
              </li>
              <li>
                <strong>Safety & Security:</strong> To prevent fraud, abuse, or to protect user
                safety, including with law enforcement to prevent imminent harm and to report
                suspected child sexual abuse or exploitation (see section 5)
              </li>
              <li>
                <strong>Service Providers:</strong> Only with vendors who sign strict data
                processing agreements (DPAs)
              </li>
              <li>
                <strong>With Your Consent:</strong> Only if you explicitly authorize sharing
              </li>
            </ul>
          </div>

          {/* International Transfers */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">8. Data International Transfers</h2>
            <p className="opacity-70 leading-relaxed">
              OneHook operates primarily in India. If you are outside India, your data
              will be transferred to and stored inside India. By using OneHook, you
              consent to this transfer. Where required by law (e.g., GDPR), we implement appropriate
              safeguards including:
            </p>
            <ul className="list-disc list-inside space-y-2 opacity-70 mt-4">
              <li>Standard Contractual Clauses (SCCs)</li>
              <li>Data Processing Agreements (DPAs)</li>
              <li>Encryption of data in transit</li>
            </ul>
          </div>

          {/* Data Retention */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">9. Data Retention</h2>
            <div className="bg-bg p-6 rounded-lg border border-border mt-4 space-y-3">
              <div>
                <strong>Active Accounts:</strong>
                <p className="opacity-70">Data retained while your account is active</p>
              </div>
              <div>
                <strong>After Deletion:</strong>
                <p className="opacity-70">
                  We delete account data within 30 days of account deletion. Some
                  records are redacted or retained as explained below, including records we
                  must keep by law.
                </p>
              </div>
              <div>
                <strong>Matching activity and analytics</strong>
                <p className="opacity-70">
                  The 72-hour limit in section 3 applies to readiness, your optional goal and
                  priorities. Turning off matching starts removal of your matching profile and
                  associated recommendations. Some interaction records and connection history
                  remain. Account deletion triggers a separate process that removes your usage
                  reports and replaces account IDs with random tokens in retained analytics
                  events. These events can retain other identifiers, including conversation IDs.
                </p>
              </div>
              <div>
                <strong>Date of Birth and Birth Details:</strong>
                <p className="opacity-70">
                  Kept while your account is active and deleted with it, together with the matching summary
                  computed from them and any record of a support correction. Removing your birth time or place
                  deletes them and their summary straight away.
                </p>
              </div>
              <div>
                <strong>Video Applications:</strong>
                <p className="opacity-70">
                  Application videos and transcripts are deleted 90 days after a decision, or 30
                  days after an approved applicant uses their invite (see section 4)
                </p>
              </div>
              <div>
                <strong>Reports and Attached Chats:</strong>
                <p className="opacity-70">
                  A chat attached to a report is deleted 180 days after the case is closed, including
                  when the reporter has deleted their account (see section 5)
                </p>
              </div>
              <div>
                <strong>Child Safety Reports:</strong>
                <p className="opacity-70">
                  Information related to suspected child sexual abuse or exploitation is preserved
                  for at least 180 days, or longer if a court or authorised agency requires it
                  (see section 5)
                </p>
              </div>
              <div>
                <strong>Backups:</strong>
                <p className="opacity-70">
                  Backups may retain data for up to 90 days for disaster recovery purposes
                </p>
              </div>
              <div>
                <strong>Legal Holds:</strong>
                <p className="opacity-70">
                  Data may be retained longer if required by legal proceedings or regulatory
                  requirements
                </p>
              </div>
            </div>
          </div>

          {/* Research and Model Training */}
          {/* Requires counsel review before prod. Mirrors the in-app research consent (Settings > Privacy,
              features/research); keep the two in step. */}
          <div id={RESEARCH_ANCHOR}>
            <h2 className="text-3xl font-serif italic mb-4">10. Research and Model Training</h2>
            <p className="opacity-70 mb-4">
              With your permission, we use some of your data to research and improve OneHook, including
              training the models that suggest introductions. This is optional and off unless you turn on
              &ldquo;Help improve OneHook&rdquo;.
            </p>
            <div className="bg-bg p-6 rounded-lg border border-border mt-4 space-y-3">
              <div>
                <strong>Purpose:</strong>
                <p className="opacity-70">
                  To study how members use OneHook and to train and evaluate the models that improve
                  matching and the app.
                </p>
              </div>
              <div>
                <strong>What data:</strong>
                <p className="opacity-70">
                  Your profile answers and your activity in the app, stored under a pseudonymous ID instead
                  of your account ID. We never include your phone number, email address, social media
                  handles, photos, videos or voice recordings, or device identifiers.
                </p>
              </div>
              <div>
                <strong>Opt-in and withdrawal:</strong>
                <p className="opacity-70">
                  Nothing is shared for research unless you agree. You can agree when we ask after you
                  finish setting up, or later in Settings &gt; Privacy. You can turn it off at any time in
                  the same place, and saying no or turning it off does not change how OneHook works for
                  you.
                </p>
              </div>
              <div>
                <strong>Deletion when you withdraw:</strong>
                <p className="opacity-70">
                  When you turn research sharing off, we delete your research data.
                </p>
              </div>
              <div>
                <strong>After account deletion:</strong>
                <p className="opacity-70">
                  If you delete your account while research sharing is on, we remove the link between your
                  pseudonymous ID and your account. The remaining research data can then no longer be
                  linked to you and may be kept for research.
                </p>
              </div>
              <div>
                <strong>Security:</strong>
                <p className="opacity-70">
                  Research data is kept in a separate, encrypted store, and access to it is restricted to
                  the people who need it for this work.
                </p>
              </div>
            </div>
          </div>

          {/* Your Rights */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">11. Your Privacy Rights</h2>
            <p className="opacity-70 mb-4">
              You have the following rights regarding your personal data:
            </p>
            <ul className="list-disc list-inside space-y-3 opacity-70">
              <li>
                <strong>Right to Access:</strong> Request a copy of all your personal data we hold
              </li>
              <li>
                <strong>Right to Correction:</strong> Update or correct inaccurate information. Your date of
                birth is corrected by our support team on request, with proof (see{' '}
                <a href="#birth-details" className="underline" data-track-exempt="duplicate: in-page anchor; the privacy screen view is already tracked">section 3</a>)
              </li>
              <li>
                <strong>Right to Deletion:</strong> Request permanent deletion of your account and
                data
              </li>
              <li>
                <strong>Right to Export:</strong> Download your data in a portable format
              </li>
              <li>
                <strong>Right to Withdraw Consent:</strong> Opt out of non-essential data collection
              </li>
              <li>
                <strong>Right to Lodge Complaints:</strong> File a complaint with your data
                protection authority
              </li>
            </ul>
            <p className="opacity-70 mt-6">
              To exercise these rights, contact us at{' '}
              <a href="mailto:privacy@onehook.club" className="text-accent font-mono">
                privacy@onehook.club
              </a>
              . We will respond within 30 days.
            </p>
          </div>

          {/* Compliance */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">12. Regulatory Compliance</h2>
            <div className="space-y-4">
              <div className="border-l-4 border-accent pl-4">
                <h4 className="font-bold mb-2">GDPR (EU General Data Protection Regulation)</h4>
                <p className="opacity-70">
                  OneHook complies with GDPR requirements for EU users, including lawful basis for
                  processing, data subject rights, and DPA requirements.
                </p>
              </div>
              <div className="border-l-4 border-accent pl-4">
                <h4 className="font-bold mb-2">CCPA (California Consumer Privacy Act)</h4>
                <p className="opacity-70">
                  For California residents, we provide rights to know, delete, and opt-out of data
                  sales (which we do not do anyway).
                </p>
              </div>
              <div className="border-l-4 border-accent pl-4">
                <h4 className="font-bold mb-2">HIPAA & HITECH</h4>
                <p className="opacity-70">
                  While OneHook does not handle health data, we implement similar security protocols
                  for all data.
                </p>
              </div>
              <div className="border-l-4 border-accent pl-4">
                <h4 className="font-bold mb-2">SOC 2 Type II</h4>
                <p className="opacity-70">
                  Our infrastructure is regularly audited for security, availability, and
                  confidentiality controls.
                </p>
              </div>
              <div className="border-l-4 border-accent pl-4">
                <h4 className="font-bold mb-2">COPPA (Children's Online Privacy)</h4>
                <p className="opacity-70">
                  OneHook is not intended for users under 18. We do not knowingly collect data from
                  minors.
                </p>
              </div>
            </div>
          </div>

          {/* Security Incident Response */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">13. Security Incident Response</h2>
            <p className="opacity-70 mb-4">In the event of a data breach, we will:</p>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>Notify affected users without undue delay (as required by law)</li>
              <li>Provide details of what data was compromised</li>
              <li>Offer credit monitoring if financial data was involved</li>
              <li>Notify regulatory authorities where required</li>
              <li>Post a public incident report within 72 hours</li>
            </ul>
          </div>

          {/* Third-Party Services */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">14. Third-Party Service Providers</h2>
            <p className="opacity-70 mb-4">
              We use limited third-party services only where necessary. All processors sign Data
              Processing Agreements (DPAs) ensuring the same level of data protection:
            </p>
            <ul className="list-disc list-inside space-y-2 opacity-70">
              <li>
                <strong>Cloud Infrastructure:</strong> Amazon Web Services (AWS) - US-based, SOC 2
                certified
              </li>
              <li>
                <strong>Email Service:</strong> SNS
              </li>
              <li>
                <strong>Video Applications:</strong> Amazon Transcribe, Amazon Rekognition and Amazon
                SageMaker, hosted
                in AWS (India region)
              </li>
              <li>
                <strong>Birthplace Search:</strong> Amazon Location Service, hosted in AWS (India region)
              </li>
              <li>
                <strong>Analytics:</strong> Hosted in AWS (India region)
              </li>
              <li>
                <strong>Payment Processing:</strong> Not yet accepting any payments
              </li>
            </ul>
          </div>

          {/* Contact */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">15. Contact Us</h2>
            <div className="bg-bg p-6 rounded-lg border border-border mt-4 space-y-3">
              <div>
                <strong>Privacy Inquiries:</strong>
                <p className="opacity-70 font-mono">
                  <a href="mailto:privacy@onehook.club" className="text-accent hover:underline">
                    privacy@onehook.club
                  </a>
                </p>
              </div>
              <div>
                <strong>Data Access Requests:</strong>
                <p className="opacity-70 font-mono">
                  <a href="mailto:privacy@onehook.club" className="text-accent hover:underline">
                    privacy@onehook.club
                  </a>
                </p>
              </div>
              <div>
                <strong>Security Issues:</strong>
                <p className="opacity-70 font-mono">
                  <a href="mailto:security@onehook.club" className="text-accent hover:underline">
                    security@onehook.club
                  </a>
                </p>
              </div>
              <div>
                <strong>General Support:</strong>
                <p className="opacity-70 font-mono">
                  <a href="mailto:support@onehook.club" className="text-accent hover:underline">
                    support@onehook.club
                  </a>
                </p>
              </div>
            </div>
          </div>

          {/* Changes to Policy */}
          <div>
            <h2 className="text-3xl font-serif italic mb-4">16. Changes to This Policy</h2>
            <p className="opacity-70">
              We may update this Privacy Policy from time to time. We will notify you of material
              changes by email or through the platform. Your continued use of OneHook after changes
              constitutes acceptance of the updated policy.
            </p>
          </div>

          {/* Footer */}
          <div className="pt-8 mt-12 border-t border-border">
            <p className="text-sm opacity-50 text-center">
              © 2026 OneHook. Your privacy is our priority. Last updated December 19, 2026.
            </p>
          </div>
        </motion.div>
      </section>

      {/* Footer */}
      <SiteFooter />
    </div>
  );
}
