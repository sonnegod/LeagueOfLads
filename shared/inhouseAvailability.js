export const inhouseAvailabilityLabels = {
  closed: 'Closed',
  admin_testing: 'Admin testing',
  visible: 'Visible, queue closed',
  open: 'Open to players',
};

export const isInhousePublic = mode => mode === 'visible' || mode === 'open';
export const isInhouseQueueEnabled = mode => mode === 'admin_testing' || mode === 'open';
export const canJoinInhouseQueue = (mode, isAdmin) => mode === 'open' || (mode === 'admin_testing' && isAdmin);
