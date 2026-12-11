import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { createToastManager, type ToastOptions } from '@tokenroll/juice/primitives'
import { createElement, type ReactNode } from 'react'

interface ToastCallOptions {
  action?: ToastOptions['action']
  description?: ReactNode
  duration?: number
}

const dashboardToastManager = createToastManager()

function withIcon(icon: ReactNode, message: ReactNode) {
  return createElement(
    'span',
    { className: 'inline-flex items-start gap-2 text-sm leading-snug font-medium' },
    createElement('span', { 'aria-hidden': 'true', 'className': 'mt-0.5 shrink-0' }, icon),
    createElement('span', { className: 'min-w-0 break-words' }, message),
  )
}

function addToast(
  tone: NonNullable<ToastOptions['tone']>,
  icon: ReactNode | null,
  message: ReactNode,
  options?: ToastCallOptions,
) {
  return dashboardToastManager.add({
    action: options?.action,
    closeLabel: '关闭通知',
    description: options?.description,
    duration: options?.duration ?? (tone === 'danger' ? 6000 : 4200),
    title: icon ? withIcon(icon, message) : message,
    tone,
  })
}

function toastBase(message: ReactNode, options?: ToastCallOptions) {
  return addToast('neutral', null, message, options)
}

const toast = Object.assign(toastBase, {
  dismiss: (id?: string) => dashboardToastManager.dismiss(id),
  error: (message: ReactNode, options?: ToastCallOptions) =>
    addToast('danger', createElement(OctagonXIcon, { className: 'size-4 text-destructive' }), message, options),
  info: (message: ReactNode, options?: ToastCallOptions) =>
    addToast('signal', createElement(InfoIcon, { className: 'size-4 text-info' }), message, options),
  loading: (message: ReactNode, options?: ToastCallOptions) =>
    addToast('neutral', createElement(Loader2Icon, { className: 'size-4 animate-spin text-signal' }), message, {
      duration: Number.POSITIVE_INFINITY,
      ...options,
    }),
  message: (message: ReactNode, options?: ToastCallOptions) =>
    addToast('neutral', null, message, options),
  success: (message: ReactNode, options?: ToastCallOptions) =>
    addToast('ok', createElement(CircleCheckIcon, { className: 'size-4 text-ok' }), message, options),
  warning: (message: ReactNode, options?: ToastCallOptions) =>
    addToast('warn', createElement(TriangleAlertIcon, { className: 'size-4 text-warn' }), message, options),
})

export { dashboardToastManager, toast }
