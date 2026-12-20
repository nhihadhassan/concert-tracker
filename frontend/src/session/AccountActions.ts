import { createContext, useContext } from 'react'

export const SignOutContext = createContext<(() => void) | undefined>(undefined)
export const useEncoreSignOut = () => useContext(SignOutContext)
