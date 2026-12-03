export const PASSWORD_MIN_LENGTH = 8;

export const PASSWORD_MAX_LENGTH = 72;

export const TERMS_VERSION_MAX_LENGTH = 32;

export const USER_EXISTS = 'User already exists';

export const USER_NOT_FOUND = 'User not found';

export const OWN_PROFILE_READ_ONLY = 'You can only view your own profile';

export const OWN_PROFILE_ONLY = 'You can only update your own profile';

export const ADMIN_ONLY_FIELDS = 'Only an admin can change role or status';

export const PASSWORD_RESET_TTL_SECONDS = 60 * 60;

export const EMAIL_VERIFICATION_TTL_SECONDS = 24 * 60 * 60;

export const RESET_LINK_INVALID =
    'This reset link has expired or was already used. Ask for a new one';

export const VERIFY_LINK_INVALID =
    'This verification link has expired or was already used. Send a new one';

export const EMAIL_ALREADY_VERIFIED = 'This email is already verified';

export const EMAIL_CHANGE_UNVERIFIED_ONLY =
    'Only an email that is not verified yet can be corrected here';

export const RESET_PATH = '/auth/reset';

export const VERIFY_PATH = '/auth/verify';
