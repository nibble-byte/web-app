import { createContext, useContext } from 'react'

interface FeatureFlagObjectContextType {
  featureFlagObject: Record<string, boolean>
}

export const FeatureFlagObjectContext = createContext<
  FeatureFlagObjectContextType | undefined
>(undefined)

export const useFeatureFlagObjectContext = (): FeatureFlagObjectContextType => {
  const context = useContext(FeatureFlagObjectContext)
  if (context === undefined) {
    throw new Error('useFeatureFlagObjectContext must be used within a FeatureFlagObjectProvider')
  }
  return context
}
