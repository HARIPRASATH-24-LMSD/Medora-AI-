import type { AppLanguage } from '../types/medora';

export interface TranslationStrings {
  appName: string;
  tagline: string;
  navDashboard: string;
  navAssistant: string;
  navMedicines: string;
  navWellness: string;
  navHealth: string;
  navAppointments: string;
  navSos: string;
  navFamily: string;
  navProfile: string;
  signOut: string;
  voiceReady: string;
  voiceListening: string;
  voiceProcessing: string;
  voiceResponding: string;
  tapToSpeak: string;
  tapToStop: string;
  tapToInterrupt: string;
  playAudio: string;
  pauseAudio: string;
  resumeAudio: string;
  stopAudio: string;
  typeFallbackPlaceholder: string;
  send: string;
  taken: string;
  missed: string;
  pending: string;
  markTaken: string;
  markMissed: string;
  addMedicine: string;
  todayMedicines: string;
  nextAppointment: string;
  hydrationToday: string;
  latestVitals: string;
  sosTitle: string;
  triggerSos: string;
  sendFamilyMsg: string;
  inviteCodeTitle: string;
  generateInvite: string;
  enterInviteCode: string;
  linkElder: string;
  elderRole: string;
  familyRole: string;
}

const TA: TranslationStrings = {
  appName: 'MEDORA AI',
  tagline: 'தமிழ் குரல்வழி முதியோர் பராமரிப்பு உதவியாளர்',
  navDashboard: 'முகப்பு',
  navAssistant: 'குரல் AI',
  navMedicines: 'மருந்துகள்',
  navWellness: 'உணவு & நீர்',
  navHealth: 'BP & சர்க்கரை',
  navAppointments: 'மருத்துவர்',
  navSos: 'அவசரம் & செய்தி',
  navFamily: 'குடும்பம்',
  navProfile: 'சுயவிவரம்',
  signOut: 'வெளியேறு',
  voiceReady: 'பேசத் தயார்',
  voiceListening: 'கேட்டுக்கொண்டிருக்கிறேன்...',
  voiceProcessing: 'புரிந்துகொண்டு பதிலளிக்கிறேன்...',
  voiceResponding: 'பதில் சொல்கிறேன்...',
  tapToSpeak: 'பேச அழுத்தவும்',
  tapToStop: 'நிறுத்தி அனுப்பவும்',
  tapToInterrupt: 'இடைமறித்து பேசவும்',
  playAudio: 'கேள்',
  pauseAudio: 'நிறுத்து',
  resumeAudio: 'தொடர்',
  stopAudio: 'முடி',
  typeFallbackPlaceholder: 'தமிழ், English அல்லது Tanglish-ல் தட்டச்சு செய்யலாம்...',
  send: 'அனுப்பு',
  taken: 'எடுத்தாச்சு',
  missed: 'தவறியது',
  pending: 'நிலுவை',
  markTaken: 'எடுத்தேன்',
  markMissed: 'தவறியது',
  addMedicine: 'புதிய மருந்து சேர்',
  todayMedicines: 'இன்றைய மருந்துகள்',
  nextAppointment: 'அடுத்த டாக்டர் சந்திப்பு',
  hydrationToday: 'இன்றைய தண்ணீர் அளவு',
  latestVitals: 'சமீபத்திய BP & சர்க்கரை',
  sosTitle: 'அவசர உதவி (SOS) & குடும்பத் தொடர்பு',
  triggerSos: 'அவசர உதவி அனுப்பு (SOS)',
  sendFamilyMsg: 'குடும்பத்திற்கு செய்தி அனுப்பு',
  inviteCodeTitle: 'குடும்ப இணைப்பு குறியீடு (Invite Code)',
  generateInvite: 'புதிய குறியீடு உருவாக்கு',
  enterInviteCode: 'அழைப்பு குறியீட்டை உள்ளிடவும்',
  linkElder: 'முதியவர் கணக்கை இணை',
  elderRole: 'முதியவர் / பயனர்',
  familyRole: 'குடும்ப உறுப்பினர் / பராமரிப்பாளர்',
};

const EN: TranslationStrings = {
  appName: 'MEDORA AI',
  tagline: 'Cloud-Synchronized Tamil & English Elderly Care Assistant',
  navDashboard: 'Dashboard',
  navAssistant: 'Voice AI',
  navMedicines: 'Medicines',
  navWellness: 'Food & Water',
  navHealth: 'BP & Sugar',
  navAppointments: 'Doctors',
  navSos: 'SOS & Messages',
  navFamily: 'Family',
  navProfile: 'Profile',
  signOut: 'Sign Out',
  voiceReady: 'Ready to Listen',
  voiceListening: 'Listening...',
  voiceProcessing: 'Understanding & Checking Records...',
  voiceResponding: 'Speaking Response...',
  tapToSpeak: 'Tap to Speak',
  tapToStop: 'Stop & Send Voice',
  tapToInterrupt: 'Tap to Interrupt & Speak',
  playAudio: 'Play',
  pauseAudio: 'Pause',
  resumeAudio: 'Resume',
  stopAudio: 'Stop',
  typeFallbackPlaceholder: 'Type in Tamil, English, or Tanglish...',
  send: 'Send',
  taken: 'Taken',
  missed: 'Missed',
  pending: 'Pending',
  markTaken: 'Mark Taken',
  markMissed: 'Missed',
  addMedicine: 'Add Medicine',
  todayMedicines: "Today's Medicines",
  nextAppointment: 'Next Doctor Appointment',
  hydrationToday: "Today's Hydration",
  latestVitals: 'Latest BP & Blood Sugar',
  sosTitle: 'Emergency SOS & Family Messages',
  triggerSos: 'Send Emergency SOS',
  sendFamilyMsg: 'Send Message to Family',
  inviteCodeTitle: 'Family Invitation Code',
  generateInvite: 'Generate Invite Code',
  enterInviteCode: 'Enter Invitation Code',
  linkElder: 'Link Elder Account',
  elderRole: 'Elder User',
  familyRole: 'Family Member / Caregiver',
};

export function getTranslations(lang: AppLanguage): TranslationStrings {
  return lang === 'ta' ? TA : EN;
}
