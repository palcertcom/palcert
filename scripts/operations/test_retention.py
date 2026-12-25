import runpy,json,unittest,hashlib
from pathlib import Path
m=runpy.run_path(str(Path(__file__).with_name('PalCert-Retention.py')))
class Tests(unittest.TestCase):
    def setUp(self):
        self.history={}
        self.containers=[]
        self.images={}
        for i in range(5):
            sha=str(i)*40
            refs=self.history[sha]={}
            for s in m['SERVICES']:
                id='sha256:'+hashlib.sha256((s+sha).encode()).hexdigest()
                ref=refs[s]=m['PREFIX']+s+'@'+id
                self.images[ref]={'RepoDigests':[ref],'Config':{'Labels':{'org.opencontainers.image.revision':sha}},'Id':id}
                if not i and s!='migrate':
                    self.containers.append({'Image':id,'Name':'/palcert-prod-'+s+'-1','State':{'Running':True,'Health':{'Status':'healthy'}}})
    def run_docker(self,*args):
        if args[:2]==('image','ls'):return '\n'.join(self.images)
        if args[0]=='ps':return 'xyz'
        if args[:2]==('container','inspect'):return json.dumps(self.containers)
        if args[:2]==('image','inspect'):return json.dumps([self.images[args[-1]]])
        raise Exception(args)
    def plan(self):return m['plan'](self.history,self.run_docker)
    def test_keep(self):
        self.assertEqual(set(self.plan()),{ref for h in list(self.history.values())[3:] for ref in h.values()})
    def test_missing(self):
        self.images.pop(next(iter(self.images)))
        self.assertRaises(ValueError,self.plan)
    def test_unhealthy(self):
        self.containers[0]['State']['Health']['Status']='starting'
        self.assertRaises(ValueError,self.plan)
    def test_stopped(self):
        self.containers.append({'Image':list(self.images.values())[-1]['Id'],'State':{'Running':False}})
        self.assertEqual(len(self.plan()),9)
    def test_extra_ref(self):
        list(self.images.values())[-1]['RepoTags']=['custom:prod']
        self.assertEqual(len(self.plan()),9)
    def test_digest_pseudotag(self):
        for ref,image in self.images.items():
            image['RepoTags']=[ref]
        self.assertEqual(len(self.plan()),10)
        for ref,image in self.images.items():
            image['RepoTags']=[ref.split('@')[0]+':<none>']
        self.assertEqual(len(self.plan()),10)
    def test_no_other(self):
        self.images['outside']=None
        self.assertEqual(len(self.plan()),10)
    def test_too_few(self):
        self.history=dict(list(self.history.items())[:2])
        self.assertEqual(len(self.plan()),0)
    def test_replay(self):
        for ref in self.plan():self.images.pop(ref)
        self.assertFalse(self.plan())
if __name__=='__main__':unittest.main()
