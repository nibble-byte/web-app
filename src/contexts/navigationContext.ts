import { createContext, useContext } from 'react'
import { PageEnum } from '../constants/mapped-enums'

interface NavigationContextType {
  currentPage: PageEnum
  handleChangePage: (page: PageEnum) => void
}

export const NavigationContext = createContext<
  NavigationContextType | undefined
>(undefined)

export const useNavigation = () => {
  const context = useContext(NavigationContext)

  if (!context) {
    throw new Error('useNavigation must be used within a NavigationProvider')
  }

  return context
}
