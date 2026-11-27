' DSH 鲸鱼桌宠启动器（双击即可，无黑窗）
' 如果你把整个文件夹移动了位置，这个脚本仍然有效，因为它按自身所在目录定位。
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")

base = fso.GetParentFolderName(WScript.ScriptFullName)
exe  = base & "\node_modules\electron\dist\electron.exe"

If Not fso.FileExists(exe) Then
  MsgBox "没找到 Electron 运行时：" & vbCrLf & exe & vbCrLf & vbCrLf & _
         "请确认 dsh-whale-pet 文件夹完整，或重新运行 npm install。", 16, "桌宠启动失败"
  WScript.Quit 1
End If

sh.CurrentDirectory = base
' 第二个参数 0 = 隐藏窗口，第三个 False = 不等待退出
sh.Run """" & exe & """ .", 0, False
