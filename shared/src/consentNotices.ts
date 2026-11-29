// The consent notice versions from config/consent_notices.json, shared by the API and the web app.
import file from '../../config/consent_notices.json' with { type: 'json' };

export interface ConsentNotice {
  version: string;
  label: string;
  /** Wording not yet approved by a lawyer. */
  draft: boolean;
  /** Offered when recording new consent. */
  current: boolean;
}

export const CONSENT_NOTICES: readonly ConsentNotice[] = file.notices;
export const CURRENT_NOTICES: readonly ConsentNotice[] = file.notices.filter((n) => n.current);
