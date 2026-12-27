import { ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { PageEnum } from '../constants/mapped-enums'
import { PAGE_ROUTES, getPageFromPath } from '../constants/routes'
import { NavigationContext } from './navigationContext'

interface NavigationProviderProps {
  children: ReactNode
}

export const NavigationProvider = ({
  children,
}: NavigationProviderProps) => {
  const location = useLocation()
  const navigate = useNavigate()

  const currentPage = getPageFromPath(location.pathname)

  const handleChangePage = (page: PageEnum) => {
    navigate(PAGE_ROUTES[page])
  }

  return (
    <NavigationContext.Provider
      value={{ currentPage, handleChangePage }}
    >
      {children}
    </NavigationContext.Provider>
  )
}