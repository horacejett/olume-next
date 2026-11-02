import hashlib,os,pathlib,shutil,subprocess,sys,tempfile
source=pathlib.Path(sys.argv[1])
results=[]
for case in ('success','bad-hash','existing-target','wrong-current','invalid-sudoers'):
    with tempfile.TemporaryDirectory(prefix='olume-install-') as temp:
        root=pathlib.Path(temp)
        home=root/'home';shutil.copytree(source,home)
        target=root/'targets';target.mkdir()
        release=root/'release';release.mkdir()
        current=root/'current';current.symlink_to(release if case!='wrong-current' else root/'wrong')
        script=(source/'install-market-admin-20261103.sh').read_text()
        name=__import__('json').loads((source/'market-admin-release.json').read_text())['release']
        script=script.replace('/opt/olume-cloud/current',str(current)).replace('/opt/olume-cloud/releases/'+name,str(release))
        script=script.replace('/root/olume-market-admin-20261103',str(root/'stage')).replace('/home/olume-admin/market-admin-20261103',str(home))
        destinations=['/usr/local/libexec/olume-market-admin-cli.mjs','/usr/local/libexec/olume-market-admin','/etc/olume-cloud/market-admin-release.json','/etc/sudoers.d/olume-market-admin']
        for i, old in enumerate(destinations): script=script.replace(old,str(target/(str(i)+'-'+pathlib.Path(old).name)))
        script=script.replace('"$(id -u)" = 0','"$(id -u)" = '+str(os.getuid())).replace('-o root -g root','-o '+str(os.getuid())+' -g '+str(os.getgid())).replace('-o root -g olume','-o '+str(os.getuid())+' -g '+str(os.getgid()))
        visudo=root/'visudo';visudo.write_text('#!/bin/sh\n'+('test "$#" -gt 1\n' if case=='invalid-sudoers' else 'exit 0\n'));visudo.chmod(0o700)
        script=script.replace('/usr/sbin/visudo',str(visudo))
        if case=='bad-hash': (home/'market-admin.py').write_text('SYNTHETIC CHANGED')
        if case=='existing-target': (target/'1-olume-market-admin').write_text('SYNTHETIC ORIGINAL')
        installer=root/'installer.sh';installer.write_text(script)
        run=subprocess.run(['/bin/sh',str(installer)],capture_output=True,timeout=15)
        if case=='success':
            assert run.returncode==0,run.stderr.decode()
            assert (target/'2-market-admin-release.json').exists()
            assert (target/'0-olume-market-admin-cli.mjs').exists()
            # wrapper和sudoers在真实系统不同父目录；fixture不能让同名文件覆盖彼此。
        elif case=='existing-target':
            assert run.returncode!=0 and (target/'1-olume-market-admin').read_text()=='SYNTHETIC ORIGINAL'
        else:
            assert run.returncode!=0
            assert list(target.iterdir())==[],case
        results.append(case)
print(__import__('json').dumps({'status':'passed','syntheticInstallerCases':results}))
