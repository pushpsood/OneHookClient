# Mr.OneHook

[The introduction](https://mr.onehook.club/) is a standalone, pre-rendered React page. It has its own CloudFront distribution and private S3 bucket. Its CDK app imports the existing wildcard certificate in the frontend account. The main site's asset sync cannot prune its files.

The main site's viewer-request function in `infra/stacks/frontend-stack.ts` redirects exactly `/onehook` and `/onehook/` on the apex and www hosts to the canonical URL. It keeps query parameters. Changes to the redirect belong with the main frontend release. The introduction stack owns the subdomain and its A and AAAA records.

## Pricing

[Mr.OneHook pricing](https://mr.onehook.club/pricing) compares Free and Pro. The introduction and pricing page are pre-rendered by the same build. CloudFront maps both `/pricing` and `/pricing/` to `/pricing/index.html` on the Mr.OneHook host. [OneHook membership pricing](https://onehook.club/pricing) stays on the main site.

The public INR amounts are in `src/mr-onehook/Pricing.tsx`. When `MR_ONEHOOK_PRO_PRICES` in OneHookUXEnhancement changes, update these amounts and the pricing tests in the same release. Public prices are in rupees and backend values are in paise. Only the signed-in app checks eligibility and loads member offers.

## Public questions

The browser loads the generated Mr OneHook SDK on the first question. It sends up to nine recent messages through the same origin. The only API behavior is an uncached JSON POST to `/api/public/product-chat`, backed by the same gamma chatbot as the main site. It has no login or member API routes. Closing the dialog clears the conversation in memory and cancels a pending request. The video loads only when the visitor opens the player.

## Build and publish the introduction alone

Run from the OneHookClient root with the frontend account's AWS profile. The production build for the main app is independent.

```sh
export AWS_PROFILE=pushp-sde-aws
npm ci
npm run lint
npm test
npm run build:mr
cert=$(aws cloudformation describe-stack-resources --region us-east-1 \
  --stack-name OneHook-Certificate-prod \
  --query "StackResources[?ResourceType=='AWS::CertificateManager::Certificate'].PhysicalResourceId" --output text)
npx cdk synth --strict --app 'npx tsx infra/stacks/mr-intro-app.ts' \
  -c certificateArn="$cert" --output cdk.out.mr
npx cdk diff --app cdk.out.mr OneHook-MrIntro-prod
npx cdk deploy --app cdk.out.mr OneHook-MrIntro-prod
node scripts/smoke-mr-onehook.mjs
```

For a local layout preview, serve `dist-infra/mr-onehook` at the root of a static HTTP server. Live chat uses the CloudFront behavior and requires the deployed host. Verify a starter, a follow-up, close, the explainer and the FAQ on desktop and mobile after deployment.
