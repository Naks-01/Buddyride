import { useEffect, useState } from 'react'

// BUNDLE MODEL: No commission. Driver keeps 100%. Profit = Bundle sales.

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'
const BLUE_NAVY = '#0A2540'

export default function LandingPage({ onLogin, onDriverLogin }: { onLogin: () => void; onDriverLogin?: () => void }) {
  const [logoIndex, setLogoIndex] = useState(0)
  const logoCandidates = ['/buddyride-logo.jpg', '/buddyride-logo-main.jpg', '/buddyridelogo.jpg']
  const logoFailed = logoIndex >= logoCandidates.length

  const driverKeeps = 100

  // FIX: Landing stuck - splash left body overflow:hidden, 100vh cut off on mobile Chrome
  useEffect(() => {
    document.documentElement.style.overflow = 'auto'
    document.documentElement.style.height = 'auto'
    document.body.style.overflow = 'auto'
    document.body.style.height = 'auto'
    document.body.style.position = 'static'
  }, [])

  const handleDriverClick = () => {
    try { localStorage.setItem('buddyride_pending_role', 'driver') } catch {}
    if (onDriverLogin) { onDriverLogin(); return }
    onLogin()
  }
  const handlePassengerClick = () => {
    try { localStorage.setItem('buddyride_pending_role', 'passenger') } catch {}
    onLogin()
  }

  const goToLegal = (path: string) => {
    window.location.href = path
  }

  const openWhatsApp = () => {
    window.open('https://wa.me/27641018991?text=Hi%20BuddyRide%20Support', '_blank', 'noopener,noreferrer')
  }

  return (
    <div className="landing-page">
      <header className="landing-header">
        {!logoFailed ? (
          <img src={logoCandidates[logoIndex]} alt="BuddyRide logo" className="landing-logo" onError={() => setLogoIndex(i => i + 1)} />
        ) : (
          <div className="landing-logo-fallback" aria-hidden="true">🚗</div>
        )}
        <div className="landing-brand">
          <div className="landing-wordmark"><span>Buddy</span><strong>Ride</strong></div>
          <div className="landing-tagline">Your community connection</div>
        </div>
        <div className="landing-location"><span aria-hidden="true">●</span> Limpopo, South Africa</div>
      </header>

      <section className="landing-hero">
        <div className="landing-hero-inner">
          <div className="landing-hero-copy">
            <div className="landing-eyebrow"><span aria-hidden="true">✦</span> LOCAL RIDES, MADE FOR LIMPOPO</div>
            <h1>Your next ride is closer than you think.</h1>
            <p className="landing-hero-description">
              Book a verified local driver in Polokwane, Seshego and Mankweng. Get where you need to go with a familiar, community-focused service.
            </p>
            <div className="landing-hero-actions">
              <button onClick={handlePassengerClick} className="landing-cta landing-cta-primary">Book a ride <span aria-hidden="true">→</span></button>
              <button onClick={handleDriverClick} className="landing-cta landing-cta-secondary">Drive with us</button>
            </div>
            <div className="landing-trust-row" aria-label="BuddyRide features">
              <span><b aria-hidden="true">✓</b> Verified drivers</span>
              <span><b aria-hidden="true">✓</b> Cash or card</span>
              <span><b aria-hidden="true">✓</b> Drivers keep {driverKeeps}%</span>
            </div>
          </div>

          <div className="landing-map-card" aria-label="BuddyRide serves Polokwane, Seshego and Mankweng">
            <div className="landing-map-heading">
              <span className="landing-map-pin" aria-hidden="true">⌖</span>
              <div><strong>Good to go, locally.</strong><small>Rides around your community</small></div>
            </div>
            <svg className="landing-map-art" viewBox="0 0 520 300" role="img" aria-label="Illustrated route connecting local Limpopo neighbourhoods">
              <path className="landing-map-road" d="M-20 82 C65 105 85 43 170 61 S284 119 361 76 464 27 540 55" />
              <path className="landing-map-road" d="M-18 205 C49 176 112 239 174 211 S281 153 353 198 447 258 538 220" />
              <path className="landing-map-road landing-map-road-light" d="M92 -18 C117 44 131 103 107 160 S93 247 128 318" />
              <path className="landing-map-road landing-map-road-light" d="M319 -15 C285 45 300 102 328 151 S355 239 327 315" />
              <path className="landing-map-route" d="M130 218 C173 185 190 124 250 129 S319 172 374 107" />
              <circle className="landing-map-stop" cx="130" cy="218" r="10" />
              <circle className="landing-map-stop landing-map-stop-end" cx="374" cy="107" r="10" />
              <g className="landing-map-car" transform="translate(238 112)">
                <rect x="0" y="0" width="46" height="34" rx="12" />
                <path d="M10 19h26l-4-9H15z" />
                <circle cx="12" cy="32" r="4" /><circle cx="34" cy="32" r="4" />
              </g>
            </svg>
            <div className="landing-map-places">
              <span>Polokwane</span><span>Seshego</span><span>Mankweng</span>
            </div>
          </div>
        </div>
      </section>

      <section className="landing-choices" aria-label="Choose your BuddyRide journey">
        <div className="landing-choice landing-choice-passenger">
          <div className="landing-choice-icon" aria-hidden="true">↗</div>
          <div className="landing-choice-copy">
            <span className="landing-choice-kicker">FOR PASSENGERS</span>
            <h2>Going somewhere?</h2>
            <p>Request a ride with a verified local driver. Pay cash or card and get a receipt for your trip.</p>
          </div>
          <button onClick={handlePassengerClick} className="landing-choice-button">Request a ride <span aria-hidden="true">→</span></button>
        </div>
        <div className="landing-choice landing-choice-driver">
          <div className="landing-choice-icon" aria-hidden="true">↗</div>
          <div className="landing-choice-copy">
            <span className="landing-choice-kicker">FOR DRIVERS</span>
            <h2>Earn on your terms.</h2>
            <p>Keep {driverKeeps}% of every fare. Choose a trip bundle when you’re ready to go online.</p>
          </div>
          <button onClick={handleDriverClick} className="landing-choice-button">Drive with BuddyRide <span aria-hidden="true">→</span></button>
        </div>
      </section>

      <section className="landing-how">
        <h2>Easy rides, in four simple steps</h2>
        <p className="landing-section-intro">From choosing your destination to arriving safely, BuddyRide keeps it straightforward.</p>
        <div className="landing-steps">
          <div className="landing-step">
            <div className="landing-step-icon" aria-hidden="true">⌖</div>
            <h3>1. Request</h3>
            <p>Enter your pickup and destination in Limpopo.</p>
          </div>
          <div className="landing-step">
            <div className="landing-step-icon" aria-hidden="true">↗</div>
            <h3>2. Get matched</h3>
            <p>A nearby verified driver can accept your ride.</p>
          </div>
          <div className="landing-step">
            <div className="landing-step-icon" aria-hidden="true">R</div>
            <h3>3. Pay your way</h3>
            <p>Pay cash or card and receive a trip receipt.</p>
          </div>
          <div className="landing-step">
            <div className="landing-step-icon" aria-hidden="true">✓</div>
            <h3>4. Ride with confidence</h3>
            <p>Use in-ride safety tools, including SOS and trip sharing.</p>
          </div>
        </div>
        <div className="landing-bundle-note">
          <div className="landing-bundle-icon" aria-hidden="true">↗</div>
          <div>
            <strong>Driving with BuddyRide?</strong>
            <p>Keep 100% of your trip fares. An active trip bundle is needed to accept rides; bundle options and expiry are shown before checkout.</p>
          </div>
          <button onClick={handleDriverClick}>Explore driving <span aria-hidden="true">→</span></button>
        </div>
        <div className="landing-safety-note">
          <strong>Safety and privacy</strong>
          <span>Verified drivers, in-ride safety tools, and clear information about your trip data.</span>
        </div>
        <div className="landing-final-actions">
          <button onClick={handlePassengerClick} className="landing-final-primary">Book a ride <span aria-hidden="true">→</span></button>
          <button onClick={handleDriverClick} className="landing-final-secondary">Become a driver</button>
          <button onClick={openWhatsApp} className="landing-final-support">WhatsApp support</button>
        </div>
      </section>

      <div style={{ background: BLUE_NAVY, color: "white", padding: "32px 20px" }}>
        <div style={{ maxWidth: 1000, margin: "0 auto", display: "flex", flexWrap: "wrap", gap: 30, justifyContent: "space-between" }}>
          <div style={{ flex: "1 1 250px" }}>
            <div style={{ fontWeight: 900, fontSize: 20 }}><span style={{ color: "#fff" }}>Buddy</span><span style={{ color: BLUE }}>Ride</span></div>
            <p style={{ fontSize: 13, color: "#B2CCFF", marginTop: 8, lineHeight: 1.5 }}>
              BuddyRide (Pty) Ltd<br/>
              E-hailing service in Limpopo, South Africa.<br/>
              Trusted in Polokwane • Mankweng • Seshego
            </p>
          </div>
          <div style={{ flex: "1 1 150px" }}>
            <h4 style={{ fontWeight: 700, fontSize: 14 }}>Company</h4>
            <div style={{ fontSize: 13, color: "#B2CCFF", marginTop: 8, lineHeight: 2 }}>
              <button onClick={handlePassengerClick} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>Book a Ride</button><br/>
              <button onClick={handleDriverClick} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>Drive With Us</button><br/>
              <button onClick={openWhatsApp} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>WhatsApp Support</button>
            </div>
          </div>
          <div style={{ flex: "1 1 150px" }}>
            <h4 style={{ fontWeight: 700, fontSize: 14 }}>Legal</h4>
            <div style={{ fontSize: 13, color: "#B2CCFF", marginTop: 8, lineHeight: 2 }}>
              <button onClick={() => goToLegal('/terms')} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>Terms &amp; Conditions</button><br/>
              <button onClick={() => goToLegal('/privacy')} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>Privacy Policy</button><br/>
              <button onClick={() => goToLegal('/terms#refunds')} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>Cancellation &amp; Refunds</button>
            </div>
          </div>
          <div style={{ flex: "1 1 200px" }}>
            <h4 style={{ fontWeight: 700, fontSize: 14 }}>Contact</h4>
            <div style={{ fontSize: 13, color: "#B2CCFF", marginTop: 8, lineHeight: 1.8 }}>
              Email: <a href="mailto:buddyride@outlook.com" style={{ color: "#B2CCFF", textDecoration: "none" }}>buddyride@outlook.com</a><br/>
              Phone: <a href="tel:0641018991" style={{ color: "#B2CCFF", textDecoration: "none" }}>064 101 8991</a><br/>
              WhatsApp: <button onClick={openWhatsApp} style={{ background: 'none', border: 'none', color: "#B2CCFF", cursor: 'pointer', padding: 0, fontSize: 13 }}>064 101 8991</button><br/>
              Address: Polokwane, Limpopo, SA<br/>
              Support: 8am - 8pm daily
            </div>
          </div>
        </div>
        <div style={{ borderTop: "1px solid #1e293b", marginTop: 24, paddingTop: 16, textAlign: "center", fontSize: 12, color: "#64748b" }}>
          © {new Date().getFullYear()} BuddyRide Pty Ltd. All rights reserved. Driver bundle purchases secured by Paystack.
        </div>
      </div>

      <div style={{ background: "#0a0a0a", padding: "14px 16px", textAlign: "center", paddingBottom: "max(14px, env(safe-area-inset-bottom))" }}>
        <p style={{ margin: 0, fontSize: 11, lineHeight: 1.5, color: "#9CA3AF", letterSpacing: "0.02em" }}>
          BuddyRide (Pty) Ltd was developed and registered by Mokgalaka Nakampe Trevor. It is 100% Black-owned.
        </p>
      </div>
    </div>
  )
}