import { useEffect } from 'react'

const sectionStyle = { margin: '28px 0' }

export default function PrivacyPage() {
  useEffect(() => {
    // FIXED: Was no document title - tab showed app name / blank, bad for SEO + accessibility
    const prev = document.title
    document.title = 'Privacy Policy | BuddyRide'
    return () => { document.title = prev }
  }, [])

  const handlePrint = () => { window.print() }
  const handleBack = () => {
    // FIXED: Was always window.location.href='/' - full reload + lost history. Now back if came from inside app, else home.
    if (window.history.length > 1) window.history.back()
    else window.location.href = '/'
  }

  return <main style={{ maxWidth: 880, margin: '0 auto', padding: '32px 20px 56px', color: '#182230', fontFamily: 'Arial, sans-serif', lineHeight: 1.65 }}>
    <style>{`@media print { .no-print { display: none !important } }`}</style>
    <div className="no-print" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
      <button onClick={handleBack} style={{ padding: '10px 16px', borderRadius: 10, border: '1px solid #D0D5DD', background: '#fff', fontWeight: 700, cursor: 'pointer' }}>← Back</button>
      <a href="/" style={{ padding: '10px 16px', borderRadius: 10, background: '#F2F4F7', color: '#182230', fontWeight: 700, textDecoration: 'none', display: 'grid', placeItems: 'center' }}>BuddyRide home</a>
      <button onClick={handlePrint} style={{ padding: '10px 16px', borderRadius: 10, border: 0, background: '#0066FF', color: '#fff', fontWeight: 800, cursor: 'pointer' }}>🖨️ Print Policy</button>
    </div>

    <h1>BuddyRide Privacy Policy</h1>
    <p><strong>Effective date: 6 November 2026</strong> • Last updated: 6 November 2026</p>
    <p>This policy explains how BuddyRide (Pty) Ltd (“BuddyRide”, “we”, “us”) handles personal information in connection with its e-hailing platform in South Africa. Our service base is Polokwane, Limpopo, South Africa. This policy supports compliance with the Protection of Personal Information Act 4 of 2013 (POPIA); it is not legal advice.</p>

    <div className="no-print" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '16px 0' }}>
      <a href="mailto:buddyride@outlook.com?subject=Privacy%20Request%20-%20BuddyRide" style={{ padding: '10px 14px', borderRadius: 10, background: '#E6F0FF', color: '#0052CC', fontWeight: 800, textDecoration: 'none' }}>✉️ Email Privacy Team</a>
      <a href="tel:+27641018991" style={{ padding: '10px 14px', borderRadius: 10, background: '#E6F0FF', color: '#0052CC', fontWeight: 800, textDecoration: 'none' }}>📞 Call 064 101 8991</a>
      <a href="https://wa.me/27641018991?text=Hi%20BuddyRide%2C%20I%20have%20a%20privacy%20question" target="_blank" rel="noreferrer" style={{ padding: '10px 14px', borderRadius: 10, background: '#ECFDF3', color: '#067647', fontWeight: 800, textDecoration: 'none' }}>💬 WhatsApp Us</a>
    </div>

    <nav aria-label="Privacy contents" style={{ background: '#f8f9fa', padding: '16px 20px', borderRadius: 12, margin: '20px 0' }}>
      <strong>On this page:</strong>
      <ol style={{ margin: '8px 0 0', paddingLeft: 20 }}>
        <li><a href="#responsible" style={{ color: '#0f4a8a' }}>Responsible party and contact</a></li>
        <li><a href="#collect" style={{ color: '#0f4a8a' }}>Information we collect</a></li>
        <li><a href="#purposes" style={{ color: '#0f4a8a' }}>Purposes and lawful justification</a></li>
        <li><a href="#sharing" style={{ color: '#0f4a8a' }}>Sharing and operators</a></li>
        <li><a href="#retention" style={{ color: '#0f4a8a' }}>Retention and deletion</a></li>
        <li><a href="#security" style={{ color: '#0f4a8a' }}>Security and confidentiality</a></li>
        <li><a href="#rights" style={{ color: '#0f4a8a' }}>Your rights and complaints</a></li>
        <li><a href="#children" style={{ color: '#0f4a8a' }}>Children</a></li>
        <li><a href="#changes" style={{ color: '#0f4a8a' }}>Changes and contact</a></li>
      </ol>
    </nav>

    <section id="responsible" style={sectionStyle}>
      <h2>1. Responsible party and contact</h2>
      <p>BuddyRide (Pty) Ltd is the responsible party for personal information processed for its own platform purposes. Contact us at <a href="mailto:buddyride@outlook.com">buddyride@outlook.com</a>, <a href="tel:+27641018991">064 101 8991</a>, or WhatsApp <a href="https://wa.me/27641018991" target="_blank" rel="noreferrer">064 101 8991</a>, support hours 8am to 8pm daily, for privacy questions or requests. Our Information Officer can be reached at <a href="mailto:buddyride@outlook.com?subject=Information%20Officer%20-%20POPIA%20Request">buddyride@outlook.com</a> with subject “Information Officer - POPIA Request”. Postal address: Polokwane, Limpopo, South Africa.</p>
    </section>

    <section id="collect" style={sectionStyle}>
      <h2>2. Information we collect</h2>
      <ul>
        <li><strong>Account and contact information:</strong> name, email address, telephone number, account identifiers, role, and authentication/security records.</li>
        <li><strong>Trip and location information:</strong> pickup/drop-off details and coordinates, route, trip status, timestamps, driver availability and location while using relevant features, and support or safety reports.</li>
        <li><strong>Identity and safety information:</strong> ID/passport number or image, selfie, driver identity and qualification documents, vehicle documents and images, verification/review status, and safety-related communications. These may be sensitive and receive restricted access.</li>
        <li><strong>Payment and bundle information:</strong> transaction references, payment status, fare and bundle records. Payment providers process card details directly; BuddyRide does not receive or store full card numbers, CVVs, or PINs. Drivers are paid directly by riders in cash or card - BuddyRide does not collect driver bank details for trip fares.</li>
        <li><strong>Technical and usage information:</strong> device/browser details, app events, diagnostics, security logs, and cookie or local-storage preferences necessary for operation and security.</li>
        <li><strong>Communications:</strong> messages sent to support, ride chat where enabled, feedback, ratings, and notices sent through configured channels.</li>
      </ul>
      <p>We collect information from you, from your use of the platform, from the other trip participant where needed for the trip, and from service providers or verification sources only where lawfully configured. We do not claim a Home Affairs, credit-bureau, or independent identity check unless a specific integration is actually in place.</p>
      {/* FIXED: Was silent on live GPS - passengers could think driver location is tracked always. Now explicit. */}
      <p><strong>Live location:</strong> Driver live location is collected only while the driver is online / on a trip, and is shown only to the assigned passenger for that trip. Passenger location is collected only when requesting / on a trip. We do not track location when the app is closed or the driver is offline.</p>
    </section>

    <section id="purposes" style={sectionStyle}>
      <h2>3. Purposes and lawful justification</h2>
      <p>We use information to create and secure accounts; match and manage rides; show necessary trip details to the passenger and assigned driver; calculate fares and process payments; assess driver eligibility and passenger safety submissions; provide support; investigate complaints, fraud, or incidents; maintain and improve reliability; meet legal, tax, accounting, and regulatory obligations; and establish, exercise, or defend legal rights.</p>
      <p>We process only for a specific, lawful purpose and rely on the applicable POPIA justification for the processing, such as taking steps requested to provide a service, compliance with a legal obligation, a legitimate interest assessed against your rights, or your consent where consent is required. We request separate, informed consent for optional processing where appropriate. You can withdraw consent prospectively, but this does not affect processing already lawfully performed or processing supported by another valid justification.</p>
      <p>We do not use automated decision-making that significantly affects you (for example, automatic account blocking) without human review where POPIA requires it. Verification decisions are reviewed by a person before a final rejection.</p>
    </section>

    <section id="sharing" style={sectionStyle}>
      <h2>4. Sharing and operators</h2>
      <p>We share only information reasonably needed for the stated purpose: trip details and necessary contact information between the assigned passenger and driver; payment details with the selected payment processor (Paystack); data with hosting, database, mapping, communications, support, and security providers acting under appropriate instructions; and information with authorities or other parties when lawfully required or necessary to protect people and legal rights. We do not sell personal information.</p>
      <p>Service providers may process information in South Africa or another country. Before any cross-border transfer, BuddyRide assesses the recipient, safeguards, and POPIA section 72 requirements and puts appropriate contractual and technical protections in place. The identity and current locations of material operators are available on request. WhatsApp messaging is used for support and notifications where you have provided your number and not opted out.</p>
      <p><strong>What we never share:</strong> Your full ID number, ID image, selfie, or driver documents are never shown to the other trip participant. Passengers see only the driver’s name, photo, vehicle, and live location for their trip. Drivers see only the passenger’s name, photo, pickup/drop-off, and trip details.</p>
    </section>

    <section id="retention" style={sectionStyle}>
      <h2>5. Retention and deletion</h2>
      <p>We retain information only as long as needed for its collection purpose, legal obligations, dispute resolution, and platform security. Our retention periods are: trip and payment records for up to five years after the transaction; account data while the account is active and up to 12 months after closure; support and safety incident records for up to five years after closure of the matter; and rejected or expired identity documents for no longer than 90 days after the decision unless a dispute, legal hold, or law requires longer. Backups may persist for up to 90 days after deletion from active systems.</p>
      <p>Live driver location is retained only while the driver is online and for a short period after going offline to resolve trip disputes, then deleted or de-identified. Trip pickup/drop-off addresses are retained as part of the trip record per the period above.</p>
      <p>Where information is no longer needed, we will securely delete it or irreversibly de-identify it, subject to legal holds and lawful retention duties. Request deletion by contacting us; we will explain any information we must retain and why.</p>
      <div className="no-print" style={{ marginTop: 12 }}>
        <a href="mailto:buddyride@outlook.com?subject=Request%20Deletion%20of%20My%20Data%20-%20POPIA&body=Hi%20BuddyRide%2C%20I%20would%20like%20to%20request%20deletion%20of%20my%20personal%20information%20under%20POPIA.%20My%20name%20is%3A%20%0A My%20phone%20is%3A%20" style={{ display: 'inline-block', padding: '10px 14px', borderRadius: 10, background: '#0066FF', color: '#fff', fontWeight: 800, textDecoration: 'none' }}>Request Deletion of My Data</a>
      </div>
    </section>

    <section id="security" style={sectionStyle}>
      <h2>6. Security and confidentiality</h2>
      <p>We use safeguards appropriate to the information and risk, such as access restrictions, authentication, encryption in transit, secure storage configuration, least-privilege provider access, monitoring, and staff confidentiality measures. No internet transmission or storage system can be guaranteed completely secure. Identity images, ID numbers, and live location are only available to people and systems with a specific operational need.</p>
      <p>If a security compromise occurs, BuddyRide will assess and respond, notify the Information Regulator and affected data subjects where POPIA requires, and provide appropriate information and mitigation guidance. Report suspected exposure promptly to <a href="mailto:buddyride@outlook.com?subject=Report%20Suspected%20Data%20Exposure">buddyride@outlook.com</a>.</p>
    </section>

    <section id="rights" style={sectionStyle}>
      <h2>7. Your rights and complaints</h2>
      <p>Subject to POPIA and other applicable law, you may request access to, correction or deletion of personal information; object to certain processing; withdraw consent where consent is the basis; ask about an automated decision that significantly affects you; or lodge a complaint. We may request information reasonably necessary to verify your identity and protect another person’s information. Contact the details in section 1. We will respond within applicable statutory time limits and explain any lawful refusal.</p>
      <p>You may also complain to the Information Regulator (South Africa) using the current contact channels published at <a href="https://inforegulator.org.za/" target="_blank" rel="noreferrer">inforegulator.org.za</a>. You are not required to contact BuddyRide first.</p>
      <div className="no-print" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
        <a href="mailto:buddyride@outlook.com?subject=POPIA%20Request%20-%20Access%20to%20My%20Data" style={{ padding: '10px 14px', borderRadius: 10, background: '#E6F0FF', color: '#0052CC', fontWeight: 800, textDecoration: 'none' }}>Request My Data</a>
        <a href="mailto:buddyride@outlook.com?subject=POPIA%20Request%20-%20Correct%20My%20Data" style={{ padding: '10px 14px', borderRadius: 10, background: '#E6F0FF', color: '#0052CC', fontWeight: 800, textDecoration: 'none' }}>Correct My Data</a>
      </div>
    </section>

    <section id="children" style={sectionStyle}>
      <h2>8. Children</h2>
      <p>The platform is not designed for users under 18 without a parent or guardian. Where information about a child is necessary, we will process it only as permitted by POPIA and applicable law, with the required competent-person consent or another lawful justification. Contact us if you believe a child’s information was provided improperly.</p>
    </section>

    <section id="changes" style={sectionStyle}>
      <h2>9. Changes and contact</h2>
      <p>We may update this policy when our practices or legal obligations change. We will publish the revised policy and effective date and provide notice or obtain renewed consent where required. The current policy is available at <a href="/privacy">/privacy</a>. Questions and privacy requests: <a href="mailto:buddyride@outlook.com">buddyride@outlook.com</a> or <a href="tel:+27641018991">064 101 8991</a>.</p>
    </section>

    <p className="no-print"><a href="/terms">Read the Terms and Conditions</a> · <a href="/">Return to BuddyRide</a></p>
  </main>
}