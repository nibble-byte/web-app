import { ReactNode } from 'react';
import { getFeatureFlags } from '../api/featureFlags';
import { FeatureFlagObjectContext } from './featureFlagContext';

interface FeatureFlag {
  feature: {
    name: string;
  };
  enabled: boolean;
}

interface FeatureFlagObjectProviderProps {
  children: ReactNode;
}

export const FeatureFlagProvider: React.FC<FeatureFlagObjectProviderProps> = ({ children }) => {
  // Fetch feature flags and create object
  const fetchFlags = async () => {
    const flags = await getFeatureFlags();
    const featureFlagObject = flags.reduce((acc: Record<string, boolean>, flag: FeatureFlag) => {
      const flagName = flag.feature?.name;
      if (flagName) {
        acc[flagName] = flag.enabled;
      }
      return acc;
    }, {} as Record<string, boolean>);

    return featureFlagObject;
  };

  // Start fetching flags
  fetchFlags().catch(() => {});

  const contextValue = {
    featureFlagObject: {},
  };

  return (
    <FeatureFlagObjectContext.Provider value={contextValue}>
      {children}
    </FeatureFlagObjectContext.Provider>
  );
};
