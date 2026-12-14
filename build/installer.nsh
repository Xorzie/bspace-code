; 14.12: после установки / обновления просим Windows обновить значки (SHCNE_ASSOCCHANGED). Без этого ярлык на рабочем
; столе мог остаться «пустым листом»: кэш значков запоминал exe в момент, когда установщик его перезаписывал.
!macro customInstall
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
