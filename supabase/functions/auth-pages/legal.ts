/**
 * Public legal pages served by the auth-pages Edge function.
 *   - HTML_TERMS    → ?page=terms
 *   - HTML_PRIVACY  → ?page=privacy
 *
 * These are required by OAuth provider consoles (X, Google) and are written
 * for a single-operator CRM with read-only Google ingestion and write-enabled
 * X publishing. Update EFFECTIVE_DATE on material changes.
 */

import { deployConfig } from "../_shared/integrationSecret.ts";
import { brand, THEME_HEAD } from "./theme.ts";
const TAILWIND = THEME_HEAD;

const EFFECTIVE_DATE = "May 7, 2026";
const ENTITY_NAME = "Chytr";
const CONTACT_EMAIL = deployConfig("SUPPORT_EMAIL", "user@example.com");
const SITE_URL = deployConfig("PUBLIC_BASE_URL", "https://example.com");

const HEADER = `
  <header class="cb-header">
    <div class="max-w-3xl mx-auto px-4 py-3 flex items-center gap-3">
      ${brand(SITE_URL)}
    </div>
  </header>`;

const FOOTER = `
  <footer class="max-w-3xl mx-auto px-4 py-8 text-xs text-gray-500 border-t border-gray-800 mt-8">
    <div class="flex flex-wrap gap-4">
      <a href="?page=terms" class="hover:text-gray-300">Terms of Service</a>
      <a href="?page=privacy" class="hover:text-gray-300">Privacy Policy</a>
      <span>Effective ${EFFECTIVE_DATE}</span>
      <span>Contact: <a href="mailto:${CONTACT_EMAIL}" class="hover:text-gray-300">${CONTACT_EMAIL}</a></span>
    </div>
  </footer>`;

export const HTML_TERMS = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Terms of Service · ${ENTITY_NAME}</title>
  ${TAILWIND}
</head>
<body class="bg-gray-950 min-h-screen text-gray-200">
  ${HEADER}
  <main class="max-w-3xl mx-auto px-4 py-10 prose prose-invert prose-sm">
    <h1 class="text-2xl font-semibold text-white mb-2">Terms of Service</h1>
    <p class="text-gray-500 text-xs mb-6">Effective ${EFFECTIVE_DATE}</p>

    <p>These Terms of Service ("Terms") govern your access to and use of the ${ENTITY_NAME} platform, including the website at ${SITE_URL}, the Console, the API, and any related services (collectively, the "Service") operated by ${ENTITY_NAME} ("we", "us", "our"). By accessing or using the Service you agree to be bound by these Terms. If you do not agree, do not use the Service.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">1. Eligibility and accounts</h2>
    <p>You must be at least 18 years old and able to enter a binding contract. You are responsible for safeguarding your credentials and for all activity that occurs under your account. Notify us immediately at ${CONTACT_EMAIL} of any unauthorized use.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">2. Connected third-party accounts</h2>
    <p>The Service can connect to third-party services such as Google (Gmail, Calendar, Drive) and X (formerly Twitter) on your authorization. You grant us permission to access these services on your behalf solely to provide the features you have enabled (for example, ingesting email and calendar content into your CRM, or publishing posts you have approved to your X account). You may revoke access at any time from the Console &rarr; Account &rarr; Integrations or directly with the third-party provider. Revocation will stop further access but does not retroactively delete data we have already processed; see the <a href="?page=privacy" class="text-indigo-400 hover:text-indigo-300">Privacy Policy</a>.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">3. Content you post via the Service</h2>
    <p>When you use the Service to publish posts to a third-party platform (for example, X), you remain solely responsible for the content of those posts and for compliance with the third party's terms and acceptable-use policies. You represent that you have all necessary rights to the content you submit, including any media (images, video) you upload to be attached to posts. We may refuse to publish content that we reasonably believe violates these Terms, third-party platform policies, or applicable law.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">4. Acceptable use</h2>
    <p>You agree not to: (a) use the Service to send spam, illegal content, or content that infringes intellectual-property or privacy rights; (b) interfere with or disrupt the Service or its infrastructure; (c) attempt to gain unauthorized access to other accounts or systems; (d) reverse engineer the Service except to the extent permitted by law; or (e) use the Service to violate the terms of a third-party platform you connect.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">5. Service availability and changes</h2>
    <p>We strive to keep the Service available but do not guarantee uninterrupted or error-free operation. We may add, remove, or modify features at any time. We may impose usage limits (for example, to comply with third-party API quotas such as the X Free tier).</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">6. Fees</h2>
    <p>Portions of the Service may require a paid subscription. Fees, billing terms, and refund eligibility (if any) will be presented at sign-up. Taxes are your responsibility unless otherwise stated.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">7. Intellectual property</h2>
    <p>${ENTITY_NAME} and its licensors retain all rights in the Service, including software, designs, and trademarks. You retain all rights in your content. You grant us a non-exclusive, worldwide, royalty-free license to host, process, and transmit your content solely to operate and improve the Service.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">8. Termination</h2>
    <p>You may stop using the Service at any time. We may suspend or terminate your access if you breach these Terms or if we are required to do so by law or by a third-party platform. On termination, your right to use the Service ends immediately. We will delete or anonymize your data in accordance with the <a href="?page=privacy" class="text-indigo-400 hover:text-indigo-300">Privacy Policy</a>.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">9. Disclaimers</h2>
    <p>THE SERVICE IS PROVIDED "AS IS" AND "AS AVAILABLE" WITHOUT WARRANTIES OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, AND NON-INFRINGEMENT. AI-GENERATED OUTPUTS MAY BE INCORRECT; YOU ARE RESPONSIBLE FOR REVIEWING ANY CONTENT BEFORE PUBLISHING.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">10. Limitation of liability</h2>
    <p>TO THE MAXIMUM EXTENT PERMITTED BY LAW, ${ENTITY_NAME.toUpperCase()} WILL NOT BE LIABLE FOR INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, OR PUNITIVE DAMAGES, OR FOR LOSS OF PROFITS, REVENUE, DATA, OR GOODWILL, ARISING FROM OR RELATED TO YOUR USE OF THE SERVICE. OUR AGGREGATE LIABILITY FOR ANY CLAIM IS LIMITED TO THE GREATER OF (A) THE FEES YOU PAID US IN THE 12 MONTHS BEFORE THE CLAIM OR (B) USD $100.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">11. Indemnification</h2>
    <p>You will defend, indemnify, and hold harmless ${ENTITY_NAME} from any third-party claim arising from (a) your use of the Service, (b) your content, or (c) your violation of these Terms or applicable law.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">12. Governing law and disputes</h2>
    <p>These Terms are governed by the laws of the State of Delaware, USA, without regard to conflict-of-laws principles. The exclusive venue for any dispute is the state and federal courts located in Delaware, and you consent to personal jurisdiction there. Either party may seek injunctive relief in any court of competent jurisdiction to protect its intellectual property.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">13. Changes to these Terms</h2>
    <p>We may update these Terms from time to time. Material changes will be communicated via the Service or by email. Continued use after the effective date of revised Terms constitutes acceptance.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">14. Contact</h2>
    <p>Questions about these Terms: <a href="mailto:${CONTACT_EMAIL}" class="text-indigo-400 hover:text-indigo-300">${CONTACT_EMAIL}</a>.</p>
  </main>
  ${FOOTER}
</body>
</html>`;

export const HTML_PRIVACY = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Privacy Policy · ${ENTITY_NAME}</title>
  ${TAILWIND}
</head>
<body class="bg-gray-950 min-h-screen text-gray-200">
  ${HEADER}
  <main class="max-w-3xl mx-auto px-4 py-10 prose prose-invert prose-sm">
    <h1 class="text-2xl font-semibold text-white mb-2">Privacy Policy</h1>
    <p class="text-gray-500 text-xs mb-6">Effective ${EFFECTIVE_DATE}</p>

    <p>This Privacy Policy explains what information ${ENTITY_NAME} ("we", "us", "our") collects when you use the platform at ${SITE_URL}, the Console, and related services (the "Service"), how we use it, and the choices you have. It applies in addition to the <a href="?page=terms" class="text-indigo-400 hover:text-indigo-300">Terms of Service</a>.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">1. Information we collect</h2>
    <ul class="list-disc pl-6 space-y-1">
      <li><strong class="text-white">Account information.</strong> Email address, name, password hash, sign-in metadata.</li>
      <li><strong class="text-white">Connected third-party content.</strong> When you connect Google or X you grant us OAuth tokens that allow read or write access (per the scopes shown at consent). For Google we read Gmail messages, Calendar events, and Drive files within the granted scopes. For X we read your handle and write posts you have approved.</li>
      <li><strong class="text-white">Content you submit directly.</strong> CRM records (contacts, accounts, notes), media uploaded for publishing (images, video), instructions to AI features.</li>
      <li><strong class="text-white">Operational data.</strong> API request logs, error logs, IP addresses, user agents, timestamps, and usage metrics.</li>
    </ul>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">2. How we use information</h2>
    <ul class="list-disc pl-6 space-y-1">
      <li>Provide, maintain, and improve the Service.</li>
      <li>Ingest connected third-party content into your CRM and produce derived data such as embeddings, summaries, and entity extractions to enable search and AI features.</li>
      <li>Publish posts and media you have scheduled to the third-party platforms you have connected.</li>
      <li>Detect, prevent, and address fraud, abuse, security, and technical issues.</li>
      <li>Communicate with you about the Service, including security and account notices.</li>
      <li>Comply with legal obligations.</li>
    </ul>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">3. AI processing</h2>
    <p>Some features use third-party large-language models (currently the xAI Grok family) to classify, summarize, or generate content based on your data. We send only the minimum content necessary for the requested feature. We do not authorize these providers to train models on your content. Outputs may be inaccurate; you are responsible for reviewing AI-generated content before publishing.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">4. Storage of secrets</h2>
    <p>OAuth refresh tokens and OAuth app credentials are stored in <strong class="text-white">Supabase Vault</strong> (encrypted at rest with envelope encryption). Plaintext tokens are accessible only to server-side code running with elevated privileges. Tokens are never embedded in HTML, client code, environment metadata, or logs.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">5. Sharing</h2>
    <p>We do not sell your personal information. We share information only with:</p>
    <ul class="list-disc pl-6 space-y-1">
      <li><strong class="text-white">Infrastructure providers</strong> that host the Service (Supabase / Postgres, Vercel, Slack, xAI). They process data on our behalf under contractual obligations.</li>
      <li><strong class="text-white">Connected third parties</strong> at your direction (for example, posting content to X using your authorized handle).</li>
      <li><strong class="text-white">Law enforcement or regulators</strong> when legally required.</li>
      <li><strong class="text-white">Successors</strong> in the event of a merger, acquisition, or asset sale, subject to equivalent privacy commitments.</li>
    </ul>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">6. Retention</h2>
    <p>We retain your information for as long as your account is active or as needed to provide the Service. You may request deletion at any time by emailing <a href="mailto:${CONTACT_EMAIL}" class="text-indigo-400 hover:text-indigo-300">${CONTACT_EMAIL}</a>. On deletion, we will remove your CRM data, embeddings, and stored OAuth tokens within 30 days, except where retention is required by law or to resolve disputes. Backup copies are purged in the normal backup rotation.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">7. Your choices</h2>
    <ul class="list-disc pl-6 space-y-1">
      <li><strong class="text-white">Disconnect integrations</strong> at Console &rarr; Account &rarr; Integrations. This deletes the stored refresh token and stops further ingestion or publishing.</li>
      <li><strong class="text-white">Revoke at the provider</strong> (Google account permissions; X authorized apps). Either path is sufficient.</li>
      <li><strong class="text-white">Access, correction, deletion, portability.</strong> Email <a href="mailto:${CONTACT_EMAIL}" class="text-indigo-400 hover:text-indigo-300">${CONTACT_EMAIL}</a> with your request. We respond within 30 days.</li>
    </ul>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">8. Google API Services compliance</h2>
    <p>Our use of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" class="text-indigo-400 hover:text-indigo-300" target="_blank" rel="noopener">Google API Services User Data Policy</a>, including the Limited Use requirements. We do not transfer Google user data to third parties except as necessary to provide or improve user-facing features, comply with applicable law, or as part of a merger, acquisition, or sale of assets with notice. We do not use Google user data to serve advertisements or for other unrelated purposes.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">9. X (Twitter) developer policy compliance</h2>
    <p>Our use of the X API and related developer products adheres to the <a href="https://developer.x.com/en/developer-terms" class="text-indigo-400 hover:text-indigo-300" target="_blank" rel="noopener">X Developer Agreement</a> and <a href="https://developer.x.com/en/developer-terms/policy" class="text-indigo-400 hover:text-indigo-300" target="_blank" rel="noopener">Developer Policy</a>. Posts are made only with your prior approval (you schedule them in the Service). We do not aggregate, resell, or republish other users' X content.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">10. Security</h2>
    <p>We use industry-standard safeguards including TLS in transit, AES encryption at rest for Vault-stored secrets, role-based access, and audit logging. No system is perfectly secure; you are responsible for safeguarding your account credentials.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">11. International users</h2>
    <p>The Service is operated in the United States. If you access it from outside the U.S., your information may be transferred to, stored, and processed in the U.S. or other jurisdictions where our service providers operate.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">12. Children</h2>
    <p>The Service is not directed to children under 13 (or the equivalent minimum age in your jurisdiction). We do not knowingly collect personal information from children.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">13. Changes to this policy</h2>
    <p>We may update this Privacy Policy from time to time. Material changes will be posted on this page with an updated effective date and, where appropriate, communicated by email.</p>

    <h2 class="text-lg font-semibold text-white mt-8 mb-2">14. Contact</h2>
    <p>Privacy questions or requests: <a href="mailto:${CONTACT_EMAIL}" class="text-indigo-400 hover:text-indigo-300">${CONTACT_EMAIL}</a>.</p>
  </main>
  ${FOOTER}
</body>
</html>`;
